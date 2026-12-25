# Plan B card (use only after a full sandbox run passes)

name: SecondLife
what: Turns photos of a secondhand item into an eBay listing through eBay's official API. An agent answers buyer questions and offers, and code enforces my price limits.
hard: Challenge: letting an agent negotiate. A policy check in code blocks any offer below 80% of the list price, whatever the agent asks for.
stack: TypeScript, Claude Managed Agents, Grok Bots, Supabase, eBay APIs

## Before use
1. Run one sandbox item from photo to published listing to Best Offer. Record the screen.
2. Publish as a new repo with fresh history. The old commits still hold the Vinted code.
