# Backrooms co-op

This project serves the browser game and a small WebSocket room server from one Node.js service.

## Run locally

```sh
npm install
npm start
```

Open `http://localhost:10000`. Host a room and join from a second browser window using the room code.

## Deploy to Render

Push this folder to a GitHub repository, then create a Render Blueprint from that repository. Render reads `render.yaml`; the game is served at `/` and multiplayer uses `/multiplayer` over WebSockets. The free instance can sleep when idle, so the first connection after a quiet period may take a little time.

## Admin panel

The admin panel opens with the `ß` key during a game. Configure `ADMIN_CODE` as a private environment variable on the Render service before using it. The code is checked on the server and is not stored in the game files. Admin sessions expire after 30 minutes, and failed sign-in attempts are rate limited.
