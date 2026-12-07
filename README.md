# Bethany Outreach Tracker

**In one line:** a simple shared tracker for our church's homeless outreach: what we handed out, what we spent, who's on the team, and what we need next.

**Who it helps:** the outreach team at Bethany. Before this, counts and receipts lived in group chats and memory. Now everyone sees the same numbers from their PC or phone, so we can plan supplies and show the church what the ministry is doing.

## Key features

- **Ministry overview:** running totals of care packages, Bibles and other items given out.
- **Items:** track supplies on hand and what we need to buy.
- **Receipts:** snap a photo of a receipt and attach it to a purchase.
- **Team:** who's serving and how to reach them.
- **Ideas & suggestions:** a place for the team to drop ideas.
- **Backup & settings:** automatic backups plus manual export/import.
- **Works on your phone:** add it to your home screen like an app (PWA with offline support).

Privacy note: it stores counts and supplies, never names or photos of the people we serve.

## Tech

- One HTML page (vanilla JavaScript, no build step) plus a service worker and web manifest
- A tiny Python server using only the standard library (`http.server`), storing data in a JSON file
- Tailscale for private phone access without opening the PC to the internet

## Screenshot

![Bethany Outreach Tracker overview (sample data, amounts hidden)](docs/screenshot.jpg)

## How to run

1. Install Python 3.9 or newer.
2. Double-click `start-tracker.bat`, or run:

   ```bash
   python server.py 8787
   ```

3. Open http://localhost:8787. On your phone, connect through Tailscale (or your local network) and add it to your home screen.

Tests: `python test_server.py` and `node outreach-tracker.test.js`.
