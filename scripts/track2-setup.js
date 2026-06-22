/**
 * track2-setup.js — Track 2 VinSolutions Email Pipeline Setup Guide
 *
 * Run: node scripts/track2-setup.js
 *
 * Prints the exact steps to configure VinSolutions to forward all lead
 * notifications and alerts to Gmail so the AI can action them.
 */

console.log(`
╔══════════════════════════════════════════════════════════════════════════════╗
║           TRACK 2 — VinSolutions Email Pipeline Setup Guide                 ║
║       Route all CRM alerts → Gmail → AI drafts to real customers            ║
╚══════════════════════════════════════════════════════════════════════════════╝

HOW IT WORKS
─────────────────────────────────────────────────────────────────────────────
VinSolutions already sends email notifications for every new lead and alert.
By configuring those notifications to go to patrickharrington@wallaceautogroup.net,
they flow through Gmail → AI ingestion automatically.

The AI parses the notification body, extracts the real customer email/phone/
vehicle of interest, and writes a draft addressed DIRECTLY to the customer —
not to the VinSolutions system address.

No VinSolutions API required. No monthly API fee.

─────────────────────────────────────────────────────────────────────────────
STEP 1 — Configure VinSolutions Lead Notification Emails
─────────────────────────────────────────────────────────────────────────────

1. Log into VinSolutions CRM at:
   https://app.vinsolutions.com

2. Go to:  Admin → Leads → Lead Routing

3. For each lead source (Internet Leads, Phone-ups, Walk-ins, Trade-ins):
   ✓ Add patrickharrington@wallaceautogroup.net as a CC/notification recipient
   ✓ Make sure "Email notification on new lead" is enabled

4. Go to:  Admin → Notifications → Email Notifications
   ✓ Enable all notification types you want actioned
   ✓ Set notification email to patrickharrington@wallaceautogroup.net

─────────────────────────────────────────────────────────────────────────────
STEP 2 — Configure VinSolutions Lead Alerts (if using Conversations)
─────────────────────────────────────────────────────────────────────────────

1. Go to:  Admin → Communications → Alerts

2. Enable email alerts for:
   ✓ New internet leads
   ✓ Unsold follow-up reminders
   ✓ Appointment reminders
   ✓ Lost leads / aging leads

3. Route all alerts to: patrickharrington@wallaceautogroup.net

─────────────────────────────────────────────────────────────────────────────
STEP 3 — Configure Medallia Survey Alerts (already flowing)
─────────────────────────────────────────────────────────────────────────────

Medallia alerts come directly to your Gmail inbox. The AI now parses them
and generates service-recovery drafts for any score ≤ 6/10.

No additional configuration needed — these are already being ingested.

─────────────────────────────────────────────────────────────────────────────
STEP 4 — Verify the Pipeline is Working
─────────────────────────────────────────────────────────────────────────────

Submit a test lead from your Wallace Mazda website, then:

1. Wait ~2 minutes (Gmail ingestion interval)
2. Check the dashboard — you should see the VinSolutions notification email
3. Click it — look for the purple "✏ Draft Ready" badge
4. The draft "To:" field should be the CUSTOMER's email, not the CRM address
5. Approve → the draft lands in Gmail ready to send

─────────────────────────────────────────────────────────────────────────────
WHAT THE AI EXTRACTS FROM NOTIFICATION EMAILS
─────────────────────────────────────────────────────────────────────────────

  Field               Pattern matched
  ─────────────────   ─────────────────────────────────────────────────────
  Customer email      "Email: ..." / "Customer Email: ..." / mailto: links
  Customer name       "Customer Name: ..." / "Name: ..." / "From: ..."
  Phone number        "Phone: ..." / "Cell: ..." / "Mobile: ..."
  Vehicle interest    "Vehicle of Interest: ..." / "2024 Mazda CX-5" etc.
  Customer message    "Comments: ..." / "Message: ..."
  Medallia score      "Score: 7/10" / "Rating: 7" etc.

─────────────────────────────────────────────────────────────────────────────
`);
