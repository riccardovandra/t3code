# Comms

Comms is your mail and chat beside the thread, so a message can become work for an agent without leaving T3 Code. To open it, choose **Comms** from **Open a surface** or the **+** menu in the workspace panel, press **C** while the empty surface picker is focused, or search for **Open Comms** in the command palette.

Without further setup, Comms reads the Slack and Gmail accounts of the MCP servers you added in **Settings → Tools**.

## Use UP Comms

[UP Comms](https://github.com/riccardovandra/up-comms) is an inbox you host on your own Cloudflare account. To show it in the Comms tab instead, go to **Settings → UP Extensions → UP Comms** and enter its address, such as `https://comms.example.com`. Enter only the address, without a path. It must use HTTPS, except on `localhost`. The setting belongs to each environment, so set it on every one whose threads should show UP Comms. Clear it to go back to the built-in panel.

Sign in to UP Comms inside the tab the first time. T3 Code has no access to that sign-in, and UP Comms receives nothing about your threads. Connecting an account and links in messages open in your browser.

**Add to composer** puts messages below what you already wrote in the open conversation. **New thread** drafts a thread in the current project with them. Neither sends anything: review the text, then send it yourself.

UP Comms stays loaded when you switch tabs or threads, so a reply you are writing is still there when you come back. Each thread's Comms tab remembers where you were.

## If it does not open

- **UP Comms cannot be reached:** nothing answered at the address. Check that it is running and that the address in Settings is right.
- **UP Comms cannot open here:** the address answered, but refused to be shown inside T3 Code or is another site. Add the T3 Code origin named in the message to UP Comms' `FRAME_ANCESTORS` setting.
- **It keeps asking you to sign in:** browsers that block cookies inside embedded pages, such as Safari, may not keep you signed in. Use **Open in browser** in the tab's header, or the desktop app.
