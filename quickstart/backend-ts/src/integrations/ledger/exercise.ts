import { isJsCantonError, type LedgerClient } from '@canton-network/core-ledger-client';
import type { LedgerCommonSchemas } from '@canton-network/core-ledger-client-types';
import type { Choice, ContractId } from '@daml/types';
import { LEDGER_REQUEST_TIMEOUT_MS } from '../../config/ledger.ts';
import { createLogger } from '../../logging/logger.ts';
import { LedgerApiError } from './error.ts';

const log = createLogger('ledger');

/** Couples a generated choice and typed arguments with its contract, parties, and disclosures. */
interface ExerciseOptions<T extends object, C, R, K> {
  contractId: ContractId<T>;
  choice: Choice<T, C, R, K>;
  argument: C;
  commandId: string;
  actAs: string[];
  disclosedContracts?: LedgerCommonSchemas['DisclosedContract'][];
}

/**
 * True when a failed submission doesn't show whether its command took effect: no answer from the ledger,
 * such as a timeout, a ledger timeout (error category 3), or an earlier submission of the command still
 * running. False for every other ledger error, including a duplicate of an accepted command.
 */
function isOutcomeUnknown(cause: unknown) {
  if (!isJsCantonError(cause)) return true;
  return cause.errorCategory === 3 || cause.code === 'SUBMISSION_ALREADY_IN_FLIGHT';
}

/**
 * Validates generated arguments before submitting one exercise with
 * TRANSACTION_SHAPE_LEDGER_EFFECTS. Selects the matching root ExercisedEvent and
 * decodes its result with the generated binding. LedgerApiError carries commandId for
 * submission or response failures, plus updateId when the confirmed response supplied it.
 * HTTP timeout cancels the request; the submitted command may still commit.
 * Logs the submission and its outcome with the same command ID. A failure is logged with the
 * ledger's error code only, because the participant logs the details under the same command ID.
 */
export async function exerciseChoice<T extends object, C, R, K>(
  connection: { client: LedgerClient; ledgerUserId: string },
  options: ExerciseOptions<T, C, R, K>,
): Promise<R> {
  const { contractId, choice, argument, commandId, actAs, disclosedContracts } = options;
  const payload = choice.argumentDecoder.runWithException(argument);
  const { choiceName } = choice;
  const { templateId } = choice.template();
  /** Fields that every log line about this command carries. */
  const command = { commandId, choiceName, templateId, contractId, actAs };
  const startedAt = performance.now();
  log.info(`Submitting ${choiceName}`, command);
  const response = await connection.client
    .post(
      '/v2/commands/submit-and-wait-for-transaction',
      {
        commands: {
          userId: connection.ledgerUserId,
          commandId,
          actAs,
          ...(disclosedContracts === undefined ? {} : { disclosedContracts }),
          commands: [
            {
              ExerciseCommand: {
                templateId,
                contractId,
                choice: choiceName,
                choiceArgument: choice.argumentEncode(payload),
              },
            },
          ],
        },
        transactionFormat: {
          // ACS_DELTA omits exercise results; LEDGER_EFFECTS includes the exercised events.
          transactionShape: 'TRANSACTION_SHAPE_LEDGER_EFFECTS',
          eventFormat: {
            filtersByParty: Object.fromEntries(actAs.map((party) => [party, {}])),
            verbose: false,
          },
        },
      },
      undefined,
      { signal: AbortSignal.timeout(LEDGER_REQUEST_TIMEOUT_MS) },
    )
    .catch((cause: unknown) => {
      const outcome = isOutcomeUnknown(cause) ? 'submission outcome unknown' : 'failed';
      log.warn(`${choiceName} ${outcome}`, {
        ...command,
        durationMs: Math.round(performance.now() - startedAt),
        ...(isJsCantonError(cause)
          ? { errorCode: cause.code }
          : { errorName: cause instanceof Error ? cause.name : 'unknown error' }),
      });
      throw new LedgerApiError('Ledger API command failed', { cause, commandId });
    });

  let updateId: string | undefined;
  try {
    const { transaction } = response;
    updateId = transaction?.updateId;
    log.info(`${choiceName} committed`, {
      ...command,
      durationMs: Math.round(performance.now() - startedAt),
      updateId,
    });
    let exercised: LedgerCommonSchemas['ExercisedEvent'] | undefined;
    for (const event of transaction.events) {
      if (!('ExercisedEvent' in event)) continue;
      const candidate = event.ExercisedEvent;
      if (candidate.contractId !== contractId || candidate.choice !== choiceName) continue;
      // Descendants have larger node IDs, including recursive exercises of the same choice.
      if (!exercised || candidate.nodeId < exercised.nodeId) exercised = candidate;
    }
    if (!exercised) throw new Error('Ledger transaction did not include the requested exercise');
    return choice.resultDecoder.runWithException(exercised.exerciseResult);
  } catch (cause) {
    // Keep the update ID when available so callers can reconcile a confirmed transaction.
    throw new LedgerApiError('Failed to decode Ledger API transaction', {
      cause,
      commandId,
      updateId,
    });
  }
}
