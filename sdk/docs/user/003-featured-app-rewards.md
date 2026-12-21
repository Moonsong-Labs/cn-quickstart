# Featured App Rewards

The Canton Network pays apps in Canton Coin (CC) for the traffic they bring. Quickstart has this on by default, and its Daml and backend contain no code for it. It uses Traffic-Based App Rewards ([CIP-0104](https://github.com/canton-foundation/cips/blob/main/cip-0104/cip-0104.md)).

## What makes it work

You need three things:

| | Who decides on MainNet | How Quickstart does it |
|---|---|---|
| **The network pays by traffic** | The Super Validators, by vote | `ADDITIONAL_CONFIG_APP_REWARDS` in [`localnet-overrides/compose.yaml`](../../../quickstart/docker/modules/localnet-overrides/compose.yaml) |
| **Your app is featured** | You apply, and the Super Validators approve | Onboarding grants it, in [`app-provider.sh`](../../../quickstart/docker/modules/splice-onboarding/docker/app-provider.sh) |
| **Your party takes part in transactions** | You, when you design your Daml | The licensing workflow |

From there it runs by itself:

1. Each transaction uses network traffic, measured in bytes.
2. The network counts the bytes that belong to your app, in rounds.
3. After a round closes, your party gets one reward coupon for it.
4. Your validator's wallet turns the coupon into CC.

## Which transactions earn

- **You submit it:** you earn for all of its traffic.
- **Someone else submits it:** the featured apps that confirm it share the traffic. Your party confirms when it signs a contract being created, or when it signs or acts on a contract being used.
- **You only observe it:** you earn nothing.

In the licensing workflow:

| Step | Submitted by | App Provider earns? |
|---|---|---|
| Request an install | App User | No. The provider only observes the request |
| Accept, create a license, renew | App Provider | Yes |
| Pay for a renewal | App User | No. The provider doesn't confirm the payment |
| Complete a renewal | App Provider | Yes |
| Expire a license | App User | Yes. The provider signed the license |

## See it working

Start Quickstart and wait about 5 minutes. A new network pays nothing for its first three rounds (0, 1 and 2).

Log in to the app as `app-provider` and open **Rewards**. The page needs the TypeScript backend (`BACKEND=ts`). It shows:

- whether the App Provider is featured, and how long a round lasts;
- each licensing transaction of the last 30 minutes that the backend recognizes (the Quickstart licensing choices), with the App Provider's part in it (submitted, confirmed or observed) and the traffic it counted;
- each round with traffic, and its coupon: waiting, issued, minted or expired.

The page reads at most 5,000 Scan events. On a busy network that covers only the oldest part of the 30 minutes, and later transactions and rounds are left out.

Your transactions are private, so Scan sees their traffic but not their contents. The backend matches Scan's records to the App Provider's own ledger to name each step, and reads the coupons from PQS. See [`modules/rewards`](../../../quickstart/backend-ts/src/modules/rewards/index.ts).

To check featured status and recent traffic from a terminal, first confirm that the App Provider is featured:

```bash
curl -s http://scan.localhost:4000/api/scan/v0/featured-apps | jq -r '.featured_apps[].payload.provider'
```

Use the app, wait a minute, then list what earned in the last 10 minutes:

```bash
curl -s http://scan.localhost:4000/api/scan/v0/events -H 'Content-Type: application/json' \
  -d "$(jq -n '{page_size: 1000, after: {after_migration_id: 0, after_record_time: (now - 600 | todate)}}')" |
  jq -r '.events[] | .verdict.record_time[11:19] as $time | .app_activity_records // empty
    | .round_number as $round | .records[] | "\($time)  round \($round)  \(.weight) bytes  \(.party | split("::")[0])"'
```

About two minutes after a round's last transaction, the provider gets its coupon. The CC then appears in the [provider's wallet](http://wallet.localhost:3000) within about 8 minutes of that.

### If nothing shows up

- **The network is new.** Wait for the first three rounds to pass.
- **The app became featured after the round opened.** That round doesn't count. Transactions go to the oldest open round, so wait a few minutes.
- **The coupon isn't minted yet.** The wallet checks only every few minutes.
- **The network was created before rewards were added to Quickstart.** Recreate it with `pnpm qs clean docker` and `pnpm qs start`. This deletes your LocalNet data.

A coupon doesn't prove that your workflow earned. The App Provider's validator also sends background transactions, and these earn too. Check the list of transactions instead.

## Change the settings

**Turn rewards off.** Set `APP_REWARDS=off` in `quickstart/.env.local`. If you are running setup anyway, `pnpm qs setup --app-rewards off` does it too, but it asks every setup question again and its defaults ignore your current answers. The app then runs as one that isn't featured. This doesn't remove a grant that already exists, so recreate the network if you have one. To turn rewards back on, set it to `on`, then run `pnpm qs stop` and `pnpm qs start`. Your data stays.

**Change the round length.** Quickstart uses a one-minute tick, and Splice's default is ten. Set `SPLICE_APP_SV_INITIAL_TICK_DURATION=10m` in `quickstart/.env.local`, then recreate the network.

**Use LocalNet without Quickstart.** `pnpm qs localnet start` pays by traffic too, but nothing is featured yet. Log in to the [provider's wallet](http://wallet.localhost:3000) as `app-provider` and grant the right from there. To change the tick, set the variable in your shell, because this stack doesn't read `.env.local`.

## On DevNet, TestNet and MainNet

- **DevNet:** you can grant the right to yourself, in your validator's wallet. Quickstart's DevNet module doesn't do it for you.
- **TestNet and MainNet:** you need approval. See [CIP-0104](https://github.com/canton-foundation/cips/blob/main/cip-0104/cip-0104.md) for how traffic-based rewards reach each network.
- **Expect far less CC.** LocalNet pays up to 100 times what your traffic costs. CIP-0104 plans a cap of 0.79, so rewards return part of your costs.
