# Atomic brand-asset publication

Stage each file outside `public/`, validate it, and publish with the repository utility:

```sh
node scripts/write-atomic.mjs /workspace/.grok/og.jpg.tmp /workspace/public/og.jpg
node scripts/write-atomic.mjs /workspace/.grok/x-banner.jpg.tmp /workspace/public/x-banner.jpg
node scripts/write-atomic.mjs /workspace/.grok/site.json.tmp /workspace/src/lib/og/site.json
```
