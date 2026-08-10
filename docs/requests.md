# Access requests — forward the relevant block to each owner

## To: Robert Mitchell (Bynder portal admin)

Subject: Bynder API token + usage report (brand portal project)

We're evaluating/building an in-house replacement for the Bynder brand portal. To take a full
safety export of our own content (metadata + originals — everything stays internal), I need:

1. A **permanent API token** from Bynder: Settings (gear) → Advanced settings → Portal settings
   → API tokens → create token with read scopes (assets:read, collections:read,
   meta.assetbank:read). If the menu isn't there, a quick ticket to Bynder support enables it.
2. From the admin **usage report**: exact storage used (GB) and number of users.
3. If visible: analytics on which UI languages users actually use, and whether anyone uses the
   crop tool / mobile app / Adobe plugins (tells us what we can skip).
4. Who holds the **Bynder contract** (renewal date, notice period, annual cost)?

## To: IT (M365 tenant admin)

Subject: Entra app registration for the new brand portal

1. New app registration "KPS Brand Portal": web redirect URI
   `https://brand.kpsworld.com/api/auth/callback/microsoft-entra-id`
   (plus `http://localhost:3000/...` same path for dev), ID tokens enabled.
2. Three **App Roles**: `admin`, `contributor`, `viewer` — assignable to security groups; create
   groups `dam-admins`, `dam-contributors`, `dam-viewers` and let Marketing manage membership.
3. Admin consent for openid/profile/email.
4. Client ID + a client secret delivered via password manager (not email).

## To: whoever owns DNS for kpsworld.com

No change yet — but confirm: who can edit the `brand.kpsworld.com` CNAME, and what the current
TTL is? At cutover we'll drop TTL to 300s a week ahead, then flip. (Currently points at Bynder.)

## To: Viktor (self)

- AWS account with me-central-1 (UAE) region enabled + an IAM identity for SST deployments.
- Check whether the brand license bundle covers **Albra** and **Sofia Pro** web use
  (ask Marketing / the brand agency that made the guidelines).
