import { z } from 'zod';

/** Google Ads lead form webhook. Unknown fields are kept for raw storage. */
export const googleAdsWebhook = z
  .object({
    lead_id: z.string().min(1).max(200),
    user_column_data: z.array(
      z
        .object({
          column_name: z.string().min(1),
          string_value: z.string(),
          column_id: z.string().min(1),
        })
        .passthrough(),
    ),
    // Optional here so a mapper can also accept a payload already stripped by the API.
    google_key: z.string().min(1).optional(),
  })
  .passthrough();

export type GoogleAdsWebhook = z.infer<typeof googleAdsWebhook>;
export type GoogleAdsPayload = Omit<GoogleAdsWebhook, 'google_key'>;

export function parseGoogleAdsWebhook(body: unknown): {
  leadId: string;
  googleKey: string | undefined;
  payload: GoogleAdsPayload;
} {
  const { google_key, ...payload } = googleAdsWebhook.parse(body);
  return { leadId: payload.lead_id, googleKey: google_key, payload };
}
