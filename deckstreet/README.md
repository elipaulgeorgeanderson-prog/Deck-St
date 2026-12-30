# Deckstreet

A multiplayer card-market trading game for friends. Everyone opens the site on their own phone or computer, the host shares a four-letter code or an invite link, and nobody needs an account.

## What's in here

- `server.js` runs every game table and serves the page. It needs nothing but Node.js 18 or newer.
- `public/` holds the page itself (`index.html`, `app.js`, and `engine.js`, which has the game rules).
- `package.json` tells the host how to start it (`npm start`).

## Put it online for free on Render

Render's free plan needs no credit card and no subscription.

1. Make a free account at github.com if you don't have one.
2. On GitHub, create a new repository (call it `deckstreet`). Choose **Public**, then click **uploading an existing file** and drag in everything from this folder: `server.js`, `package.json`, `README.md` and the `public` folder. Click **Commit changes**.
3. Make a free account at render.com. Signing up with your GitHub account is quickest.
4. In Render, click **New** → **Web Service**, connect GitHub if it asks, and pick the `deckstreet` repository.
5. Fill in:
   - **Language / Runtime:** Node
   - **Build command:** `npm install`
   - **Start command:** `npm start`
   - **Instance type:** Free
6. Click **Deploy**. After a couple of minutes Render shows your site's address, something like `https://deckstreet-abcd.onrender.com`. That's the link to send friends.

## Good to know about the free plan

- If nobody has used the site for 15 minutes, Render puts it to sleep. The next visit wakes it in about a minute, so open it a minute before game time. While a game is running the page keeps it awake.
- Restarts wipe games in progress, so start a new table if that happens.
- Free sites get 750 hours a month, more than enough for game nights.

## Try it on your own computer

With Node.js installed, run `npm start` in this folder and open http://localhost:3000.
