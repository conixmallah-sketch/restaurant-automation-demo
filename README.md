# TableOrder

TableOrder is a monochrome, Apple-inspired QR table ordering, live kitchen board, and owner management system built with React, Tailwind CSS, and Firebase (Firestore + Authentication).

## First-Run Firebase Setup

1. **Enable Authentication Sign-In Methods**
   - Open your project in the [Firebase Console](https://console.firebase.google.com/).
   - Go to **Authentication → Sign-in method**.
   - Enable **Anonymous** (for frictionless guest table ordering).
   - Enable **Email/Password** (for staff and owner login).

2. **Create the Firestore Database**
   - Go to **Firestore Database → Create database**.
   - Use the `(default)` database in production mode (or the provisioned database configured in `firebase-applet-config.json`).

3. **Publish Security Rules**
   - Copy the contents of `firestore.rules` from this repository into **Firestore Database → Rules** and click **Publish** (or deploy via Firebase CLI: `firebase deploy --only firestore:rules`).

4. **Create the First Owner Account**
   - Go to **Authentication → Users → Add user** and create your owner email and password.
   - Copy the new user's **UID** (you can also sign in at `/staff` to view and copy your UID from the **No access yet** screen).
   - Go to **Firestore Database → Data**, start collection `staff`, set Document ID to `<owner UID>`, and add field:
     - `role` (string): `"owner"`
   - For kitchen staff, create their Authentication user and add `staff/<kitchen UID>` with `role = "kitchen"`.

5. **Authorize Your Deployed Domain**
   - Go to **Authentication → Settings → Authorized domains**.
   - Add your deployed production domain (and preview domain if applicable).

## Routes

- `/` — Customer table menu & live order tracker (`/?table=1`, `/?table=2`, etc.)
- `/staff` — Staff sign-in and role redirect
- `/staff/kitchen` — Live Kitchen Display System (`kitchen` or `owner`)
- `/staff/admin` — Owner Dashboard (`owner` only)

## Local Development

```bash
npm install
npm run dev
```
