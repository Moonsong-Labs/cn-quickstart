// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

// Runs the LocalNet integration suite. Importers use `run.ts`, so this file needs no
// `import.meta.main` check, which is never true for a `.ts` entry before Node.js 24.3.
import { runIntegration } from './run.ts';

await runIntegration();
