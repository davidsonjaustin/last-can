# Last Can

## ▶ [Open the app: davidsonjaustin.github.io/last-can](https://davidsonjaustin.github.io/last-can/)

A private, offline tracker for tapering off nicotine pouches and quitting for good. It runs as a home-screen web app on iPhone: no App Store, no accounts and no tracking. All data stays on the device.

## Install on iPhone
1. Open the GitHub Pages URL in **Safari**.
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. Open it once from the home screen while you have internet. After that it works offline.

## What it does
- **Baseline:** log each pouch with one tap (3 / 6 mg or a custom strength), optionally tagged with a trigger.
- **Morning check-in:** pick the kind of day (work / day off / travel / event) and roughly when you'll go to bed. This sets the day's mg budget and spaces pouches across your waking hours.
- **Plan:** a short step-down taper (−50% by week 1, −75% by week 2), quit on a fixed date, or a custom length. Event days borrow from the rest of the week.
- **Quit:** counts pouch-free days. A slip never erases them, and logging one opens a "lapse, not relapse" flow.
- **Craving tool:** a timer, a breathing pacer, your if-then plans, and options to try, each labeled with how strong its evidence is. It learns how long your own cravings usually last.
- **Insights:** mg per day against your plan, the hours you use most (workdays vs. other days), triggers, the 3 vs 6 mg mix, money spent and saved.
- **Doctor export:** a one-page summary and a CSV of every entry.
- **Backup and restore:** a JSON file you can save to Files or iCloud Drive.

## Development
Plain HTML, CSS and JS with no build step. Serve the folder with any static server.
When you deploy changes, bump `VERSION` in `sw.js` so installed copies pick up the update. The app shows an "update ready" banner.

This is a personal tracker, not medical advice.
