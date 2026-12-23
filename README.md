# Cloudperch (first version)
Unofficial browser client for Xbox Cloud Gaming. Not affiliated with Microsoft.

## Run locally
Node 20+. `npm install`, then `npm start`, then open http://localhost:3000

## Deploy to Render
Push to a private GitHub repo, create a Blueprint from it, and set APP_PASSCODE (8+ characters).

## Status
Written: Microsoft device-code sign-in, entitled cloud game list, favorites, recently played, stream session, fullscreen, controller status.
NOT tested against a real Xbox account or real video/audio.
Missing: controller remapping, settings pages, stream quality stats, automatic reconnect, mouse support.

## Limits
Uses undocumented endpoints and a Microsoft client ID inside xal-node; it may break or breach Microsoft's terms.
Tokens are held in server memory, so restarts sign you out. For personal use only.

## Credits
xal-node and xbox-xcloud-player by unknownskl (MIT). Session flow follows Greenlight (MIT, (c) UnknownSKL).
