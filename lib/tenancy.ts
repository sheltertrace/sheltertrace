import { IS_DEMO } from "./demo";

// platform_customers.id of the shelter this deployment serves: Morgan County
// Animal Services (account_type 'shelter'). The only place this value lives in
// app code. The demo database has no animals.platform_customer_id column, so
// nothing is sent there.
export const SHELTER_PLATFORM_CUSTOMER_ID: string | null = IS_DEMO ? null : "cdd3410d-f112-4be8-acb6-15b1e103815d";

/**
 * The customer a newly created animal belongs to: the signed-in staff
 * account's platform_customer_id, or the shelter's when the account predates
 * that column (5 shelter accounts are still NULL). Null in the demo.
 */
export function animalPlatformCustomerId(user: { platform_customer_id?: string | null } | null | undefined): string | null {
  if (IS_DEMO) return null;
  return user?.platform_customer_id || SHELTER_PLATFORM_CUSTOMER_ID;
}
