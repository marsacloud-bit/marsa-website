# Blue Sea user guide

Blue Sea is a platform for customs-clearance and transport work: from the client's request to the customs declaration, containers, transport, empty return, costs, the draft invoice in the accounting program (such as Daftra) and reports.

<!-- env:staging -->
> This is a staging environment: test data only. Do not upload real or sensitive documents, and do not reuse a password from another service.
<!-- /env -->

## Guides

| Guide | For |
|---|---|
| [Organization administration](admin.md) | Organization owner, organization admin, branch manager, supervisor |
| [Operations and messaging](ops.md) | Clearance staff, transport staff, operations manager |
| [Finance and billing](finance.md) | Accountant, accounts manager |
| [Client portal](client-portal.md) | Clients |
| [Platform admin](platform.md) | Platform admins (organizations and plans) |

## How do I sign in?

Open the sign-in page (`login.html`). It has three buttons for the office team and a link for clients:

| Button | For |
|---|---|
| "Organisation sign-in" | The office owner: manages the team, the admins and the organisation settings |
| "Management sign-in" | Office admins, branch managers and supervisors |
| "Staff sign-in" | Clearance and transport staff, accountants, accounts managers, operations managers |
| "A client of the office? Sign in to the client portal" | The office's clients |

1. Pick your button, then enter your e-mail and password.
2. If the button does not match your account, a message points you to the right one.
3. The office team lands on the "Staff console", clients on the "Client portal".
4. If you received an invitation: open the invitation link, sign in (or create an account) **with the invited e-mail**, then press "Accept the invitation".

> The system never sends invitation e-mails. The link is shown once to the person who created it, and they send it to you themselves.

## How do I find my way around?

The side menu of the "Staff console" is split into groups that fold open and closed, and shows **only what your role allows**:

| Group | Main sections |
|---|---|
| "Daily work" | "My day", "Incoming requests", "Transactions", "Clients", "Contact messages" |
| "Operations" | "Alerts", "Daily schedule", "Exceptions", "Parties & carriers", "Drivers" |
| "Reports & search" | "Advanced search", "Reports", "Monthly Fasah reconciliation" |
| "Messaging" | "Inbox", "Contacts", "Templates & instructions", "Channels" |
| "Finance" | "Supplier invoices", "Payments & disbursements", "Client custody", "Billing", "Accounting link" |
| "Administration & settings" | "Team", "Organization", "Branches", "Document rules", "Operations log", "Audit log" |
| "Standalone staff pages" | "User guide" and other staff pages |
| "Client portal" and "Website pages" | Open what a client and a visitor see |

- You may not see every section: some are hidden by the office, some belong to certain roles only.
- The "?" button in the top bar opens this guide.
- Search: type in the search box at the top, or press `Ctrl+K` (`⌘K` on a Mac), and type a B/L, container, declaration, client or section name.
- "Active organization": if you belong to more than one organization, pick it in the switcher at the top.
- Language: use the Arabic / English switch. This guide follows the interface language.

## Roles in short

| Role | Main work |
|---|---|
| Organization owner | Everything an organization admin does; only the owner adds or deactivates admins and transfers the ownership |
| Organization admin | Everything inside the organization: settings, branches, team, document rules, channels |
| Branch manager | Works like an operations manager inside the branch; invites the branch's staff and portal clients |
| Supervisor | Reads all operational sections, approves replies, sees the audit log; does not triage messages or approve money |
| Operations manager | Requests, transactions, operations, reply approval |
| Clearance staff | Requests, transactions, declarations, documents, sending approved replies |
| Transport staff | Containers, appointments, transport trips |
| Accountant | Supplier invoices, costs, client charges, billing intents |
| Accounts manager | Everything the accountant does + approvals + "Accounting link" |
| Client | The client portal only: own transactions, containers, issued invoices, documents |

> The interface hides what your role cannot do, but **the database decides** every action. "You are not allowed to perform this action" means the server refused and nothing was saved.

## Common messages

| Message | Meaning |
|---|---|
| "The result could not be confirmed because the connection dropped…" | Retry safely; no duplicate will be created |
| "Your organization reached its plan limit (…). Nothing was saved." | The plan does not allow another record of this kind; the organization admin contacts the platform team |
| "The organization's subscription is not active (…)." | The subscription term has ended: you can view and update data but cannot create new records. If the organization is suspended or cancelled, access is blocked entirely for staff and clients (data kept) until the platform team reactivates it — in that case staff see the general "no permission" page, not this message |

## What the system does not do

- It never sends an e-mail or WhatsApp message by itself. Every reply needs an approval and then a separate manual send.
<!-- env:staging -->
- While the channel is in **mock** mode nothing actually leaves.
<!-- /env -->
<!-- env:staging -->
- It does not connect to a real Daftra account while the connection is in mock mode: the connection is a **mock** and sync jobs stay "queued" unless the worker runs.
<!-- /env -->
- It never treats automatic analysis (category, extracted references, summary, draft) as fact before a staff member confirms it.
- It never deletes records: a correction is a new record or a cancellation with a reason, and everything stays in the history.
