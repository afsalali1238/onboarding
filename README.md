# Kasper client onboarding call (internal)

A guided call form for onboarding customers and suppliers. Each step shows the script to read, then answers to tap. The next lines change with the answer: documents sent or not, expired licence, wants credit, busy, wrong person, no answer, not interested, supplier.

Saving writes one row to a Google Sheet and puts the trade licence, VAT certificate and other files in a private Drive folder for that client. The form then gives you the right WhatsApp follow-up message to copy or open in WhatsApp.

The **Add docs** tab finds a client by reference (`CL-261215-0001`) and adds documents that arrive after the call.

## Files

| File | What it is |
| --- | --- |
| `Code.gs` | Server: access check, saving, Drive uploads |
| `Index.html` | The call form with the script |
| `appsscript.json` | Manifest: scopes and web app settings |

## Security

This holds client data and trade documents, so it is built differently from the public vendor form.

- **No public page and no open endpoint.** There is no `doPost`. The form runs only as an Apps Script web app, and the page talks to the server through `google.script.run`, which needs Google sign-in.
- **Allowlist.** Every server call checks the signed-in Google account against `ALLOWED_EMAILS` in Script Properties. Anyone else sees "Access denied". Denied attempts are written to the **Access log** sheet.
- **Private files.** Each client gets a folder under *Kasper Client Onboarding (internal)* in the owner's Drive. Nothing is shared by link. Sheet links open only for people the folder is shared with.
- **Checks on input.** PDF, JPG and PNG only, 10 MB per file, 15-digit TRN, and cell values starting with `=`, `+`, `-` or `@` are stored as text.
- **Alert email (optional)** names only the company, status and caller. No files and no TRN.
- **Audit.** Each row records who made the call. Saves, lookups and updates go to **Access log**.

## Set up (one time, about 10 minutes)

1. Create a new Google Sheet named **Kasper Client Onboarding**. Keep it private.
2. Go to **Extensions → Apps Script**.
3. In the editor:
   - Replace `Code.gs` with this repo's `Code.gs`.
   - Add an HTML file named `Index` (**+ → HTML**) and paste `Index.html`.
   - **Project Settings → Show "appsscript.json"**, then replace it with this repo's `appsscript.json`.
4. Select `setup` in the function menu and click **Run**. Approve the permissions. This creates the **Clients** sheet, the **Access log** sheet and the private Drive folder, and allows your own account.
5. **Deploy → New deployment → Web app**
   - Execute as: **Me**
   - Who has access: **Anyone with Google account** (sign-in is still required, and the allowlist decides who gets in)
   - Click **Deploy** and copy the `/exec` link. Bookmark it.

### Give someone else access

Google only tells the script who is signed in when that person is in the same Google Workspace as the owner. So:

- **kasperpro.com accounts on Google Workspace:** add their email in `setAllowedEmails()`, run it once, and they can open the link.
- **Personal Gmail accounts:** these can't be identified under "Execute as Me", so they are denied. Either use a kasperpro.com Workspace account, or change the deployment to *Execute as: User accessing the web app* and share the Sheet and the Drive folder with them as Editor.

### Optional settings (Project Settings → Script Properties)

| Property | Purpose |
| --- | --- |
| `ALLOWED_EMAILS` | Comma-separated list of who can use the form |
| `NOTIFY_EMAIL` | Send a short alert to this address on each save, e.g. `ops@kasperpro.com` |

## Updating

After changing `Code.gs` or `Index.html`: **Deploy → Manage deployments → Edit → Version: New version → Deploy**. The link stays the same.
