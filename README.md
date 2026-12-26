# SecondLife on your phone

Take photos of a secondhand item and share them from your iPhone. SecondLife identifies the item and uses live ebay.co.uk listings to set its price. It publishes the listing and answers buyers within your rules.

## How it works

One Shortcut, three Grok Bots and a Mac that holds the eBay credentials.

### Where each part runs

![Where each part runs](docs/architecture.svg)

The bots write rows in Supabase. The Mac checks `policy.json` before it calls eBay.

| Step | Who does it | What the Mac does |
|---|---|---|
| Identify the item, find the RRP | Bot 1 + Tavily | nothing |
| Price from ebay.co.uk listings, write the eBay listing | Bot 2 + Tavily | publishes through the eBay API |
| Answer eBay questions and Best Offers | Bot 4 | sends the reply or offer through the eBay API |

### One item, share to live

![One item, share to live](docs/item-flow.svg)

Supabase row changes hand the item from the researcher to the eBay poster. The Mac picks up the finished listing.

### A Best Offer, end to end

![A Best Offer, end to end](docs/buyer-flow.svg)

The Mac submits Bot 4's policy-bound answer only after checking `policy.json` again.

## What the agents may do

| Action | Who decides | Hard limit in the worker |
|---|---|---|
| Identify the item and price it from live eBay comps | researcher | read-only APIs |
| Publish the listing | seller agent | price between `min_price_gbp` and `max_price_gbp`, title ≤ 80, auto-decline ≥ floor |
| Answer buyer questions | seller agent | no emails, phone numbers, outside links or off-platform payment words |
| Accept or counter a Best Offer | seller agent | never below the floor (`floor_ratio` × list price) |
| Returns, cancellations, bundles, anything unclear | you | the agent escalates to your phone |

eBay itself auto-accepts offers at or above the accept line and auto-declines below the floor. The agent handles the band in between.

## Setup

You need an eBay developer keyset, an Anthropic API key, Node 22 and `python3`. Start on the eBay sandbox. Switch to production when a sandbox item has gone through end to end.

1. Keys. Put these lines in `agent/.env` (`chmod 600`):

   ```
   ANTHROPIC_API_KEY=sk-ant-...
   EBAY_ENV=sandbox
   EBAY_APP_ID=...
   EBAY_CERT_ID=...
   EBAY_DEV_ID=...
   EBAY_RUNAME=...          # developer.ebay.com ▸ User Tokens ▸ Get a Token from eBay via Your Application
   EBAY_POSTCODE=...        # where items ship from
   INTAKE_SECRET=...        # openssl rand -hex 24
   NTFY_TOPIC=...           # secondlife-ebay-<random>
   TAVILY_API_KEY=...
   ```

   `TAVILY_API_KEY` enables researcher web search.

2. Worker and eBay account:

   ```bash
   cd agent/worker && npm install
   npx tsx worker.ts login     # sign in as the seller (a sandbox test user on sandbox), paste the redirect URL back
   npx tsx worker.ts setup     # business policies + inventory location, saved to agent/.ebay-setup.json
   npx tsx worker.ts check     # one comps search and one user-token refresh
   ```

3. Run `cd agent && ./launch.sh setup` to create the environment, the `ebay-items` memory store and the three Claude agents.

4. Phone: follow [docs/iphone-shortcut.md](docs/iphone-shortcut.md).

5. Run:

   ```bash
   cd agent/worker && caffeinate -i npx tsx worker.ts watch
   ```

The worker listens on port 4747.

## Reviewing uncertain inbox actions

Keep all pollers for one seller on the same local run directory. The worker
records each reply or offer under `agent/runs/inbox-outcomes/<environment>/`.
It records `sent` after eBay confirms the action. A timeout or interrupted send
leaves a `needs_review` file that blocks another send across restarts.

Stop all pollers before reconciling an action. Use the listing and message or
offer IDs in the logged file to check eBay. If eBay confirms delivery or the
result remains unclear, leave the file in place. Only after confirming the
action never happened, move its file to a separate archive and restart the
worker. Files ending in `.rejected-<uuid>` already allow retries. The worker
still honors the old `ebay-seen.json` cache.

## Policy

`agent/policy.md` is what the agent reads. `agent/policy.json` holds the numbers the worker enforces. Change both together.

## Limits

- Sold prices come from eBay's Marketplace Insights API, which needs separate approval. Until then the researcher prices from active listings and discounts them toward a fast-sale price.
- The sandbox has little listing data, so comps there are thin. Real pricing needs `EBAY_ENV=production`.
- The Mac must be awake with the worker running.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md).
