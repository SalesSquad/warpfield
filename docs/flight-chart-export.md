# Flight chart export

Open **Chart → Download chart** to save the recorded course, cleared sectors and log in versioned JSON (`warpfield.flight-chart/v1`). The button enables after the first sample or sector. Download is local and does not call Grok or erase the chart. The file may contain sector names and log text; share it separately only if intended.

Verify the actual browser download with `WARPFIELD_CHROME=/path/to/chromium node scripts/flight-chart-browser.mjs`, or omit the binary override with Playwright's browser installed. The smoke runs the local app, loads a synthetic browser-local saved flight with the existing chart storage format, reads the actual browser download and checks that reload retains the chart.
