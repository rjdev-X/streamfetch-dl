COOKIES FOLDER
==============

Put your YouTube cookie files in THIS folder, one file per account:

    cookies/account1.txt
    cookies/account2.txt
    cookies/account3.txt   ...as many as you like

How to get a file
  1. Open a private/incognito browser window and sign in to YouTube.
  2. Use a "cookies.txt" browser extension to export the cookies (Netscape format).
  3. Save it here, then close the private window.
     (Keep the window closed afterwards: an open browser rotates the session and the exported copy stops working.)

What happens next
  - `npm start` and `npm run setup` notice new or changed files here and bundle them
    (encrypted) into the package, then rebuild automatically.
  - `npm publish` does the same before uploading.
  - Your bots/projects that install the package need no cookie setup at all.
  - If YouTube refuses one account, streamfetch-dl switches to the next one by itself.

Handy commands
  npm run bundle-cookies -- --list       show how many sessions are bundled (no secrets printed)
  npm run bundle-cookies -- --replace cookies/*.txt   forget the old ones, keep only these

Notes
  - Only youtube.com / google.com cookies are kept; signed-out files are skipped.
  - This folder is git-ignored and is never uploaded as files. Only the encrypted result is.
  - Use throwaway accounts: a published package can be unpacked by anyone who installs it.
