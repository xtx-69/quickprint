# QuickPrint

QuickPrint accepts print orders for local shop collection. Customers upload PDF, JPEG or PNG files, select printing options, and pay by direct UPI or Cash at Shop. Staff approve each order and start printing from a private dashboard. A Python agent on the shop Mac pulls print jobs over HTTPS and sends them to the local CUPS queue.

## Repository

| Path | Contents |
| --- | --- |
| `src/app` | Next.js App Router storefront, checkout, admin dashboard and route handlers |
| `src/components` | Tailwind and shadcn/ui components |
| `src/lib` | Validation, Supabase clients and shop scoping |
| `supabase/migrations` | PostgreSQL schema, private buckets, RLS and transactional operations |
| `print-agent` | macOS CUPS integration, renderer, local journal and login installer |
| `tests` | Database workflow integration test |
| `.github/workflows` | Verification on pushes and pull requests |

## 1. Set up Supabase

Use a dedicated Supabase project for each deployment environment. The migration creates the initial QuickPrint shop and a disabled Epson EcoTank L3216 printer. Pricing and payment methods become available when an owner configures them.

1. Install Node.js 24, npm, Git and the Supabase CLI. For a local Supabase stack, also start Docker and run `supabase start` from the repository. If you use an existing local stack, apply the new migrations with `supabase migration up --local`.
2. For hosted Supabase, create a project, run `supabase login`, and link with `supabase link --project-ref YOUR_PROJECT_REF`. Apply the checked-in migrations with `supabase db push`. If your CLI prompts for a target, choose the linked hosted project explicitly. Apply these migrations to staging first.
3. In hosted Supabase Auth settings, disable new user sign-ups and keep the email sign-in provider enabled. In **Authentication → Users**, create a staff email/password user with email confirmation enabled or use the dashboard's confirmed-user option. Configure allowed Site URL and redirect URLs for your deployment.
4. Copy the user's UUID. In the SQL Editor, create their shop membership.

```sql
insert into public.admins (user_id, shop_id, role)
select 'REPLACE_WITH_AUTH_USER_UUID'::uuid, id, 'owner'
from public.shops
where slug = 'quickprint';
```

Repeat with `operator` for staff who need to manage orders, jobs and payment verification. Owners can also edit shop settings, pricing and printers, issue or revoke agent tokens, and record refunds. Disable access by removing that user's shop membership. Keep at least one owner.

Copy `.env.example` to `.env.local` and fill in the following values. For local Supabase, get the API URL and keys from `supabase status`. For hosted Supabase, find them in the project's Connect dialog or API Keys settings.

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Project API URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Publishable or legacy anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Supabase secret or legacy service-role key |
| `QUICKPRINT_SHOP_SLUG` | `quickprint` for the initial shop |
| `QUICKPRINT_RATE_SECRET` | A distinct random secret for hashing rate-limit subjects |
| `CRON_SECRET` | A different random secret for the cleanup endpoint |

Use `openssl rand -hex 32` to generate each application secret. Store the values in your environment manager and keep `.env.local` out of Git.

```sh
npm ci
npm run dev
```

Open `http://localhost:3000` for the storefront and `http://localhost:3000/admin` for staff sign-in. Local tests can use the embedded PostgreSQL suite without Docker. [Supabase migration documentation](https://supabase.com/docs/guides/local-development/database-migrations)

## 2. Publish privately on GitHub and deploy with Vercel

1. Create a private GitHub repository named `quickprint` in your account or organization. If the workspace is still uncommitted, stage the source, review `git diff --cached`, and commit on `main`. The example environment contains only variable names.
2. If the initial commit has a local author, set your Git identity and use `git commit --amend --reset-author --no-edit` before the first push so GitHub can associate the commit with your account. Point `origin` to your repository and push `main`.

```sh
git remote add origin git@github.com:YOUR_ACCOUNT/quickprint.git
git push -u origin main
```

3. In Vercel, choose **Add New → Project** and import the GitHub repository. Use the Next.js preset and Node.js 24. Set the production branch to `main`.
4. Add all values from the environment table in Vercel. Mark server-only values as sensitive. Give preview deployments a separate Supabase project and separate secrets if previews will exercise checkout. Keep production credentials scoped to Production.
5. Deploy and open the production domain over HTTPS. A push to the production branch triggers a Vercel build and deployment. Apply database migrations to the target project before promoting application changes that depend on them.
6. Check that Vercel registers the daily cleanup route in `vercel.json`. It authenticates with `CRON_SECRET` and removes expired checkout uploads that were never attached to orders. Submitted documents and proofs need a shop-defined retention procedure. When deleting retained files, use Supabase Storage APIs and account for order records that still reference those files.

[GitHub integration for Vercel](https://vercel.com/docs/git/vercel-for-github)

## 3. Install the Epson driver and set up the Mac

1. Install the Epson L3216 printer driver for the Mac's installed macOS release. Connect the powered printer by USB. In **System Settings → Printers & Scanners**, add it and select the Epson driver. Leave printer sharing and remote CUPS access disabled. [Epson L3216 support and downloads](https://www.epson.co.in/Support/Printers/All-In-One/L-Series/Epson-L3216/s/SPT_C11CJ68511)
2. Print a one-page local test from Preview. Record the CUPS queue name and inspect the advertised options.

```sh
lpstat -p -d
lpstat -v
lpoptions -p YOUR_CUPS_QUEUE -l
ioreg -p IOUSB -l -w 0
```

3. Install Python 3.11 or newer on the Mac. Open **Admin → Settings → Local print agents** and create one token for this Mac. Copy it immediately into the local configuration. Run the following from the repository.

```sh
cd print-agent
python3.11 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
cp config.example.json config.json
chmod 600 config.json
```

4. In `config.json`, set `backend_url` to the production HTTPS Vercel URL without a trailing route. Set `storage_host` to the hostname in the Supabase API URL. Add the agent token and replace the example printer key with the exact CUPS queue name. Set `usb_match` to a distinctive Epson USB product or serial string reported by `ioreg`. A USB queue is reported online only while that match is present and CUPS is accepting jobs.
5. In **Admin → Printers**, edit the seeded Epson printer, set the exact CUPS queue name, select the agent and enable the printer. Use the inspection command before accepting orders. The agent offers A3 and automatic double-sided printing only when CUPS advertises compatible options. A driver-specific colour choice can be mapped under `options.ink` using a value from `lpoptions`. For example, set `"colour": "ColorModel=RGB"` only if the installed driver lists that exact choice. Set any verified driver-specific photo media or quality choice under `photo_options`.

```sh
.venv/bin/python agent.py --config config.json --inspect YOUR_CUPS_QUEUE
.venv/bin/python agent.py --config config.json
```

6. Stop the foreground process after checking the first heartbeat. Install the per-user LaunchAgent to start the agent at login.

```sh
.venv/bin/python install-launch-agent.py --config config.json
launchctl print "gui/$(id -u)/in.quickprint.print-agent"
```

The agent logs to `~/Library/Application Support/QuickPrint/agent.log`. Keep the state directory and its SQLite journal when updating or reinstalling. The Mac needs to stay awake and logged in while printing. Queued jobs wait for the printer and agent to reconnect. To stop the agent, run `launchctl bootout "gui/$(id -u)/in.quickprint.print-agent"`. Revoke the old token in Admin before replacing it.

## 4. Open the storefront for orders

1. In **Pricing Management**, create a rate for each supported service, paper, colour and side combination you want to sell. Set the rate per printed page. Use **All printers** for a shop-wide rate, or select a printer to override it for the same combination. A disabled printer-specific rule takes precedence over its shop-wide equivalent. Add a photo rate and enable the Photos service on the printer to offer photo orders.
2. In **Settings**, add the shop's collection address and configure the minimum, service fee and optional urgent charge. Urgent jobs take priority when a printer asks for its next job.
3. In **Payment Management**, enable Cash at Shop, direct UPI, or both. For UPI, enter the VPA and account holder name. A static QR upload is optional. Verify that both the order QR and any uploaded shop QR point to the intended account.
4. Confirm that the frontend displays the configured printer, supported settings and rates.

Cash orders start at **Cash Pending**. Staff can start a cash print job after approving the order. Collect cash and record **Cash Received** before completing it. For UPI, staff verify the UTR and amount in their bank or UPI app before marking the payment **Paid**. UPI verification is required before queueing the print job. A refund entry records a refund already issued outside QuickPrint.

Customers can select **Automatically select a connected printer** in checkout. QuickPrint chooses an enabled printer that reports a fresh connection and supports the selected settings and rate. It prefers the shop’s default printer when eligible. A customer can select a printer manually to place an order for a temporarily unavailable queue. Existing orders keep their assigned printer.

Owners can open **Admin → Printers** and use **Use as default** beside a USB printer detected by a running agent. The printer needs to be installed in macOS Printers & Scanners before the agent can detect its CUPS queue.

## 5. What happens when a print is interrupted

The admin pages show an approval popup when an order is waiting. Use **Approve & Print** in the popup or order details to approve the order and queue it in one action. Use **View order** or dismiss the popup if you want to review it first. On the order details page, **Approve only** lets you approve now and use **Start printing** later. The assigned agent receives a short lease, downloads private signed files, applies the selected ranges, and renders one collated spool document. It records intent before sending anything to CUPS and stores the returned CUPS job ID in a local journal. A crash during dispatch triggers inspection for the original CUPS job. The agent sends an ambiguous result back for staff reconciliation before anyone can retry.

The printer status in Admin identifies whether the USB device is disconnected, the print agent heartbeat is missing, or the Epson driver reports an issue such as a paper jam or communication error. The Mac agent checks again after the device reconnects. A preparation failure before CUPS dispatch can be retried from the order. For a dispatch that could have printed, compare the CUPS queue, agent log and physical output. Confirm an entirely printed order as ready, or cancel any remaining CUPS job and confirm that a retry is safe. Record what you checked. QuickPrint uses the CUPS result alongside staff inspection because CUPS can report completion before staff have inspected the paper.

## 6. Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
cd print-agent
.venv/bin/python -m unittest discover
```

The database integration test applies all migrations and exercises order submission, scoped authorization, price snapshots, duplicate UTR protection, manual payment transitions, offline queues, job leases, safe retries and completion. The agent tests cover rendering and recovery without sending a second job.

Before opening the shop to customers, run the complete acceptance test on the physical Epson L3216:

1. Use a test PDF with visibly numbered pages and a JPG or PNG. Upload both and confirm previews, page counts, replace/remove controls and live pricing. Try an unsupported file and check the validation message.
2. Order two copies of a custom range, including a colour image where supported. Choose Cash at Shop and save the displayed Order ID. Check that **Awaiting Approval** is explicit and the print queue contains no job before you choose **Approve & Print** or use the separate approval and print actions.
3. Choose **Approve & Print** while the Mac agent is stopped. Start it and verify the job is dispatched once, reaches CUPS completion, and produces the correct number of physical sheets with the expected pages, paper and colour. Test only settings the Epson driver reports.
4. Confirm physical output, mark the order ready, record cash received, and mark it completed. Check the dashboard totals.
5. Test a separate low-value direct UPI order against the actual bank account. Confirm the intent or QR uses the configured VPA, amount and reference, a duplicate UTR is rejected, and UPI requires bank-side verification before printing.
6. Check that an unauthenticated browser cannot view admin pages or file previews. Use a second shop or test account to verify isolation. Confirm that agents cannot claim jobs assigned to another Mac.

### Windows print agent

The agent also supports Windows 10 and 11. Install the printer driver and add the printer in **Settings → Bluetooth & devices → Printers & scanners**. In Admin → Settings, create an agent token, then run PowerShell from the `print-agent` folder:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\install-windows.ps1 -BackendUrl "https://your-quickprint-domain.example" -StorageHost "your-project-ref.supabase.co" -Token "TOKEN_FROM_ADMIN" -PrinterName "Epson L3216"
& .\.venv\Scripts\python.exe .\agent.py --config .\config.json
```

Keep the process running, or add it to Windows Task Scheduler at user logon. Each computer needs its own agent token. The website can be opened from any browser, while the agent on the computer connected to the printer reports availability and receives approved jobs.

## Operational details

- Checkout supports up to five documents of 12 MiB each, PDFs of up to 200 pages, up to 50 copies and at most 1,000 printed pages per order. The server verifies type, size, page counts, ranges, capabilities and pricing before accepting an order.
- Supabase table grants, RPC grants and RLS restrict direct access. The Next.js server verifies the Supabase Auth user and their shop membership. Admin previews and agent downloads use 90-second signed links. Signed uploads go directly to private Storage.
- Rate limiting stores short-lived hashed subjects. Checkout stores an opaque, short-lived browser cookie to bind uploads to a submission and make duplicate submit attempts idempotent. There are no customer accounts or contact fields.
- The storefront resolves a single shop by `QUICKPRINT_SHOP_SLUG`. Multiple shops share the schema and remain isolated by shop ID. Use separate storefront deployments with distinct slugs to serve additional shops.

## Storefront artwork

The storefront image is `public/print-studio.jpg`, generated with the built-in ImageGen tool and optimized for the site. ImageGen prompt:

> Use case: product-mockup. Asset type: right half of a premium local print shop website hero. A compact charcoal desktop printer, shot in a photographic studio from elevated three-quarter front view, with a single warm white sheet emerging toward the viewer, a few matte lavender and cream sheets resting underneath, one paper with a violet abstract geometric design. Background and tabletop are seamless solid light lavender #EEE9FF. Art direction is photorealistic premium editorial product photography, soft directional light, harmonious violet and charcoal palette. Let the printer sit comfortably centrally with breathing room around object, bottom paper fully visible. Wide 4:3 frame. No logos, no readable text, no graphic overlays, no border.
