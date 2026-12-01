# Open Graph brand assets

Create a custom share card for games, interactive experiences and brand-forward apps. Keep the application build moving while assets are produced.

## Brand-asset pass:

Own `public/og.jpg`, `public/x-banner.jpg` and `src/lib/og/site.json`. Keep `/workspace/.grok/og-pending` fresh while work is active; the marker is stale after 10 minutes.

Never `wait_tasks` for this pass; never `get_task_output` from it. The completion notification carries the result without blocking the application work.

Validate the result with:

```sh
node scripts/brand-check.mjs --game
```

Generate staged files outside `public/`, then publish them with the repository's atomic hand-over utility. Exact recipes are in `references/`.
