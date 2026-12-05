import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader, setResponseHeader } from "@tanstack/react-start/server";
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import diningImage from "@/assets/event-dining.jpg";
import fashionImage from "@/assets/event-fashion.jpg";
import nightlifeImage from "@/assets/event-nightlife.jpg";
import propertyImage from "@/assets/event-property.jpg";
import { getSql } from "./db.server";
import { enquiryConfirmationEmail, memberEmailHtml, memberPasswordResetEmail, newsletterAdminEmail, newsletterConfirmationEmail, publicEnquiryEmail, sendMemberEmail, memberWelcomeEmail } from "./email.server";
import { profileSlug, type EventItem, type Track, type WallPost } from "./data";
import { getEmailValidationMessage } from "./email";
import { normalizeWhatsAppNumber } from "./phone";
import { isValidPassword } from "./password";

export type HomepageMediaItem = { id: string; slot: "gallery" | "top_pick"; title: string; caption: string; imageUrl: string; mediaType: "image" | "video"; captionsUrl?: string; linkUrl: string; displayOrder: number };
export type PeopleProfile = { id: string; category: "artist" | "influencer"; name: string; role: string; subtitle: string; bio: string; imageUrl: string; instagramUrl: string; tiktokUrl: string; youtubeUrl: string; xUrl: string; displayOrder: number };
export type Venue = { id: string; slug: string; category: string; name: string; tagline: string; description: string; location: string; highlights: string[]; offer: string; featuredDate: string | null; imageUrl: string; galleryImages: string[]; websiteUrl: string; moreInfoUrl: string; displayOrder: number; featured: boolean };

function isMissingVenueTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return message.includes("venues") && message.includes("does not exist");
}

const scrypt = promisify(scryptCallback);
const adminNotificationEmail = () => process.env["RSVP_ADMIN_NOTIFICATION_EMAIL"] || "info@rsvpdxb.com";
const MEMBER_COOKIE = "rsvp_member_session";
const SESSION_DURATION_SECONDS = 60 * 60 * 12;

function cookieValue(name: string): string | null {
  const cookie = getRequestHeader("cookie") ?? "";
  const pair = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null;
}

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, expectedHex] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !expectedHex || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
  const actual = (await scrypt(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("base64url");
  const hash = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${hash.toString("hex")}`;
}

async function currentMember() {
  const token = cookieValue(MEMBER_COOKIE);
  if (!token) return null;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const sql = getSql();
  const rows = (await sql`
    SELECT m.id, m.name, m.email, m.track, m.points, m.rank, m.city,
      m.mobile, m.handle, m.followers,
      COALESCE(m.joined, m.created_at::date)::text AS joined,
      m.member_number AS "memberNumber"
    FROM member_sessions s
    JOIN members m ON m.id = s.member_id
    WHERE s.token_hash = ${tokenHash} AND s.expires_at > now() AND m.status = 'approved'
    LIMIT 1
  `) as unknown as { id: string; name: string; email: string; track: Track; points: number; rank: string; city: string; mobile: string; handle: string; followers: number; joined: string; memberNumber: number }[];
  return rows[0] ?? null;
}

type EventRow = Omit<EventItem, "image" | "images" | "video" | "videos"> & { image_key: string; image_data: string | null; image_gallery?: string[] | null; video_url?: string | null; video_gallery?: string[] | null; track_capacities?: Partial<Record<Track, number>> | null; influencer_deliverables?: string | null; map_url?: string | null; endDate?: string | null; end_time?: string | null; gates_open_time?: string | null; ticket_url?: string | null; reservation_phone?: string | null; creator_pass_note?: string | null; creator_pass_form_url?: string | null; age_restriction?: string | null; application_deadline?: string | null; action_label?: string | null };

const EVENT_IMAGES: Record<string, string> = {
  "atlantis-chef-table": diningImage,
  "jumeirah-spring-launch": fashionImage,
  "dubai-hills-preview": propertyImage,
  "marina-sunset-session": nightlifeImage,
  "difc-art-night": fashionImage,
  "beach-club-opening": nightlifeImage,
};

function mapEvent(row: EventRow): EventItem {
  const { image_data, image_key, image_gallery, video_url, video_gallery, influencer_deliverables, map_url, endDate, end_time, gates_open_time, ticket_url, reservation_phone, creator_pass_note, creator_pass_form_url, age_restriction, application_deadline, action_label, ...event } = row;
  const images = image_gallery?.length ? image_gallery : image_data ? [image_data] : [];
  return {
    ...event,
    image: images[0] || EVENT_IMAGES[image_key] || (row.status === "closed"
      ? "linear-gradient(135deg, hsl(36 36% 20%), hsl(24 34% 10%))"
      : EVENT_IMAGES["atlantis-chef-table"]!),
    images,
    influencerDeliverables: influencer_deliverables ?? "",
    mapUrl: map_url ?? "",
    ...(endDate ? { endDate } : {}),
    endTime: end_time ?? "",
    gatesOpenTime: gates_open_time ?? "",
    ticketUrl: ticket_url ?? "",
    reservationPhone: reservation_phone ?? "",
    creatorPassNote: creator_pass_note ?? "",
    creatorPassFormUrl: creator_pass_form_url ?? "",
    ageRestriction: age_restriction ?? "",
    applicationDeadline: application_deadline ?? "",
    actionLabel: /ticket link to add/i.test(action_label ?? "") ? "" : action_label ?? "",
    ...((video_gallery?.length ? video_gallery : video_url ? [video_url] : []).length ? {
      video: (video_gallery?.length ? video_gallery : [video_url!])[0],
      videos: video_gallery?.length ? video_gallery : [video_url!],
    } : {}),
  };
}

export const listPublishedEvents = createServerFn({ method: "GET" }).handler(async () => {
  const sql = getSql();
  let rows: EventRow[];
  try {
    rows = (await sql`
      SELECT id, title, brand, COALESCE(to_char(date, 'YYYY-MM-DD'), '') AS date, time, venue, area,
        category, tracks, capacity, confirmed, dress_code AS "dressCode", about,
        included, who_is_invited AS "whoIsInvited", host_note AS "hostNote",
        ticket_url, reservation_phone, creator_pass_note, age_restriction, hashtag,
        to_char(application_deadline, 'YYYY-MM-DD') AS application_deadline, action_label,
        track_capacities AS "trackCapacities", influencer_deliverables, map_url,
        to_char(end_date, 'YYYY-MM-DD') AS "endDate", end_time, gates_open_time,
        CASE WHEN status = 'published' AND COALESCE(end_date, date) < (NOW() AT TIME ZONE 'Asia/Dubai')::date THEN 'closed' ELSE status END AS status,
        image_key, image_data, image_gallery, video_url, video_gallery, creator_pass_form_url,
        latest_event AS "latestEvent", top_pick AS "topPick"
      FROM events WHERE status IN ('published', 'closed') ORDER BY date, time
    `) as unknown as EventRow[];
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (!message.includes("latest_event") && !message.includes("top_pick") && !message.includes("video_gallery")) throw error;
    let hasLatestColumn = !message.includes("latest_event");
    let hasTopPickColumn = !message.includes("top_pick");
    let hasVideoGalleryColumn = !message.includes("video_gallery");
    const legacyQuery = () => `
      SELECT id, title, brand, COALESCE(to_char(date, 'YYYY-MM-DD'), '') AS date, time, venue, area,
        category, tracks, capacity, confirmed, dress_code AS "dressCode", about,
        included, who_is_invited AS "whoIsInvited", host_note AS "hostNote",
        ticket_url, reservation_phone, creator_pass_note, age_restriction, hashtag,
        to_char(application_deadline, 'YYYY-MM-DD') AS application_deadline, action_label,
        track_capacities AS "trackCapacities", influencer_deliverables, map_url,
        to_char(end_date, 'YYYY-MM-DD') AS "endDate", end_time, gates_open_time,
        CASE WHEN status = 'published' AND COALESCE(end_date, date) < (NOW() AT TIME ZONE 'Asia/Dubai')::date THEN 'closed' ELSE status END AS status,
        image_key, image_data, image_gallery, video_url,
        ${hasVideoGalleryColumn ? "video_gallery" : "ARRAY[]::text[]"} AS video_gallery, creator_pass_form_url,
        ${hasLatestColumn ? "latest_event" : "TRUE"} AS "latestEvent",
        ${hasTopPickColumn ? "top_pick" : "FALSE"} AS "topPick"
      FROM events WHERE status IN ('published', 'closed') ORDER BY date, time
    `;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        rows = (await sql.query(legacyQuery())) as unknown as EventRow[];
        break;
      } catch (legacyError) {
        const legacyMessage = legacyError instanceof Error ? legacyError.message.toLowerCase() : "";
        if (legacyMessage.includes("latest_event") && legacyMessage.includes("does not exist")) hasLatestColumn = false;
        else if (legacyMessage.includes("top_pick") && legacyMessage.includes("does not exist")) hasTopPickColumn = false;
        else if (legacyMessage.includes("video_gallery") && legacyMessage.includes("does not exist")) hasVideoGalleryColumn = false;
        else throw legacyError;
        if (attempt === 2) throw legacyError;
      }
    }
    console.warn("Customer events are using compatibility fallbacks; apply the event section and video gallery migrations to enable all event media.");
  }
  return rows.map(mapEvent);
});

export const listLiveWallPosts = createServerFn({ method: "GET" }).handler(async () => {
  const sql = getSql();
  const rows = (await sql`
    SELECT post.id, post.brand, post.type, post.body,
      to_char(post.created_at AT TIME ZONE 'Asia/Dubai', 'DD Mon YYYY') AS posted,
      post.boosted,
      post.status, post.event_id AS "eventId"
    FROM wall_posts AS post
    LEFT JOIN events AS event ON event.id = post.event_id
    WHERE post.status = 'live'
      AND post.created_at >= now() - interval '30 days'
      AND (
        post.event_id IS NULL
        OR (
          event.status = 'published'
          AND event.date >= (NOW() AT TIME ZONE 'Asia/Dubai')::date
        )
      )
    ORDER BY post.created_at DESC
    LIMIT 50
  `) as unknown as WallPost[];
  return rows;
});

export const getEventById = createServerFn({ method: "GET" })
  .validator((eventId: string) => eventId)
  .handler(async ({ data: eventId }) => {
    const sql = getSql();
    const rows = (await sql`
      SELECT id, title, brand, COALESCE(to_char(date, 'YYYY-MM-DD'), '') AS date, time, venue, area,
        category, tracks, capacity, confirmed, dress_code AS "dressCode", about,
        included, who_is_invited AS "whoIsInvited", host_note AS "hostNote",
        ticket_url, reservation_phone, creator_pass_note, age_restriction, hashtag,
        to_char(application_deadline, 'YYYY-MM-DD') AS application_deadline, action_label,
        track_capacities AS "trackCapacities", influencer_deliverables, map_url,
        to_char(end_date, 'YYYY-MM-DD') AS "endDate", end_time, gates_open_time,
        CASE WHEN status = 'published' AND COALESCE(end_date, date) < (NOW() AT TIME ZONE 'Asia/Dubai')::date THEN 'closed' ELSE status END AS status,
        image_key, image_data, image_gallery, video_url, video_gallery, creator_pass_form_url
      FROM events WHERE (
        id = ${eventId}
        OR lower(trim(both '-' from regexp_replace(title, '[^a-z0-9]+', '-', 'gi'))) = ${eventId}
      ) AND status IN ('published', 'closed')
      ORDER BY CASE WHEN id = ${eventId} THEN 0 ELSE 1 END, date DESC NULLS LAST, created_at DESC
      LIMIT 1
    `) as unknown as EventRow[];
    return rows[0] ? mapEvent(rows[0]) : null;
  });

export const listHomepageMedia = createServerFn({ method: "GET" }).handler(async () => {
  const sql = getSql();
  const rows = (await sql`
    SELECT id, slot, title, caption, image_url AS "imageUrl", COALESCE(media_type, 'image') AS "mediaType", COALESCE(captions_url, '') AS "captionsUrl", link_url AS "linkUrl", display_order AS "displayOrder"
    FROM site_media WHERE active = TRUE ORDER BY slot, display_order, created_at DESC
  `) as unknown as HomepageMediaItem[];
  return rows;
});

export const listPeopleProfiles = createServerFn({ method: "GET" }).handler(async () => {
  const sql = getSql();
  const rows = (await sql`
    SELECT id, category, name, role, subtitle, bio, image_url AS "imageUrl",
      instagram_url AS "instagramUrl", tiktok_url AS "tiktokUrl",
      youtube_url AS "youtubeUrl", x_url AS "xUrl", display_order AS "displayOrder"
    FROM people_profiles WHERE active = TRUE AND lower(trim(name)) <> 'influencers' ORDER BY category, display_order, created_at DESC
  `) as unknown as PeopleProfile[];
  return rows;
});

export const listVenues = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const sql = getSql();
    const rows = (await sql`
      SELECT id, slug, category, name, tagline, description, location, highlights, offer,
        to_char(featured_date, 'YYYY-MM-DD') AS "featuredDate", image_url AS "imageUrl", gallery_images AS "galleryImages",
        website_url AS "websiteUrl", more_info_url AS "moreInfoUrl",
        display_order AS "displayOrder", featured
      FROM venues WHERE active = TRUE ORDER BY CASE category
        WHEN 'Our partners' THEN 1 WHEN 'Desi luxe' THEN 2 WHEN 'Dinner to party' THEN 3
        WHEN 'Bars & night culture' THEN 4 WHEN 'Coffee' THEN 5 ELSE 6 END, display_order, name
    `) as unknown as Venue[];
    return rows;
  } catch (error) {
    if (isMissingVenueTable(error)) return [];
    throw error;
  }
});

export const listFeaturedVenues = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const sql = getSql();
    const rows = (await sql`
      SELECT id, slug, category, name, tagline, description, location, highlights, offer,
        to_char(featured_date, 'YYYY-MM-DD') AS "featuredDate", image_url AS "imageUrl", gallery_images AS "galleryImages",
        website_url AS "websiteUrl", more_info_url AS "moreInfoUrl",
        display_order AS "displayOrder", featured
      FROM venues WHERE active = TRUE AND featured = TRUE ORDER BY display_order, name LIMIT 12
    `) as unknown as Venue[];
    return rows;
  } catch (error) {
    if (isMissingVenueTable(error)) return [];
    throw error;
  }
});

export const submitVenueEnquiry = createServerFn({ method: "POST" })
  .validator((input: { venueId: string; name: string; email: string; phone?: string; consent: boolean }) => input)
  .handler(async ({ data }) => {
    const venueId = String(data.venueId ?? "").trim();
    const submittedName = String(data.name ?? "").trim();
    const submittedEmail = String(data.email ?? "").trim().toLowerCase();
    const submittedPhone = String(data.phone ?? "").trim();
    if (!venueId || venueId.length > 180) throw new Error("Choose a valid venue.");
    if (!data.consent) throw new Error("Please agree before continuing to the venue website.");
    if (submittedName.length < 2 || submittedName.length > 120) throw new Error("Enter your name.");
    if (!submittedEmail || getEmailValidationMessage(submittedEmail)) throw new Error("Enter a valid email address.");
    if (submittedPhone && !/^\+?[\d\s().-]{8,22}$/.test(submittedPhone)) throw new Error("Enter a valid phone number or leave it blank.");

    const sql = getSql();
    const member = await currentMember();
    const rows = (await sql`
      SELECT id, name, website_url AS "websiteUrl", more_info_url AS "moreInfoUrl"
      FROM venues WHERE id = ${venueId} AND active = TRUE AND content_reviewed = TRUE LIMIT 1
    `) as { id: string; name: string; websiteUrl: string; moreInfoUrl: string }[];
    const venue = rows[0];
    if (!venue) throw new Error("This venue is no longer available.");
    const destination = String(venue.websiteUrl || venue.moreInfoUrl || "").trim();
    let redirectUrl: URL;
    try { redirectUrl = new URL(destination); } catch { throw new Error("This venue does not have an enquiry website available yet."); }
    if (!["https:", "http:"].includes(redirectUrl.protocol)) throw new Error("This venue does not have a valid enquiry website.");
    redirectUrl.searchParams.set("utm_source", "rsvpdxb");
    redirectUrl.searchParams.set("utm_medium", "venue_enquiry");
    redirectUrl.searchParams.set("utm_campaign", "venue_top_picks");

    const name = member?.name || submittedName;
    const email = member?.email || submittedEmail;
    const phone = submittedPhone || member?.mobile || "";
    const id = randomBytes(16).toString("hex");
    await sql`
      INSERT INTO venue_enquiries
        (id, venue_id, venue_name, visitor_name, visitor_email, visitor_phone, member_id, destination_url)
      VALUES
        (${id}, ${venue.id}, ${venue.name}, ${name}, ${email}, ${phone}, ${member?.id || null}, ${destination})
    `;
    const fields = [
      { label: "Venue", value: venue.name },
      { label: "Name", value: name },
      { label: "Email", value: email },
      { label: "Phone", value: phone || "Not provided" },
      { label: "Account", value: member ? "RSVP member" : "Guest" },
      { label: "Destination", value: destination },
      { label: "Reference", value: id },
    ];
    const adminDelivery = await sendMemberEmail({
      to: adminNotificationEmail(),
      subject: `New venue enquiry: ${venue.name}`,
      text: fields.map(({ label, value }) => `${label}: ${value}`).join("\n"),
      html: publicEnquiryEmail({ kind: "venue website referral", name, email, fields }),
    });
    return { saved: true, adminEmailSent: adminDelivery.sent, redirectUrl: redirectUrl.toString() };
  });

export const getVenueBySlug = createServerFn({ method: "GET" })
  .validator((slug: string) => slug)
  .handler(async ({ data: slug }) => {
    try {
      const sql = getSql();
      const rows = (await sql`
        SELECT id, slug, category, name, tagline, description, location, highlights, offer,
          to_char(featured_date, 'YYYY-MM-DD') AS "featuredDate", image_url AS "imageUrl", gallery_images AS "galleryImages",
          website_url AS "websiteUrl", more_info_url AS "moreInfoUrl",
          display_order AS "displayOrder", featured
        FROM venues WHERE active = TRUE AND slug = ${slug} LIMIT 1
      `) as unknown as Venue[];
      return rows[0] ?? null;
    } catch (error) {
      if (isMissingVenueTable(error)) return null;
      throw error;
    }
  });

export const getPeopleProfileById = createServerFn({ method: "GET" })
  .validator((profileKey: string) => profileKey)
  .handler(async ({ data: profileKey }) => {
    const sql = getSql();
    const byId = (await sql`
      SELECT id, category, name, role, subtitle, bio, image_url AS "imageUrl",
        instagram_url AS "instagramUrl", tiktok_url AS "tiktokUrl",
        youtube_url AS "youtubeUrl", x_url AS "xUrl", display_order AS "displayOrder"
      FROM people_profiles WHERE active = TRUE AND lower(trim(name)) <> 'influencers' AND id = ${profileKey} LIMIT 1
    `) as unknown as PeopleProfile[];
    if (byId[0]) return byId[0];

    // Use the same slug normalization as the profile links so punctuation,
    // accents, and whitespace cannot make a valid name URL miss its record.
    const profiles = (await sql`
      SELECT id, category, name, role, subtitle, bio, image_url AS "imageUrl",
        instagram_url AS "instagramUrl", tiktok_url AS "tiktokUrl",
        youtube_url AS "youtubeUrl", x_url AS "xUrl", display_order AS "displayOrder"
      FROM people_profiles WHERE active = TRUE AND lower(trim(name)) <> 'influencers'
    `) as unknown as PeopleProfile[];
    return profiles.find((profile) => profileSlug(profile.name) === profileKey) ?? null;
  });

export const getMemberRsvps = createServerFn({ method: "GET" }).handler(async () => {
  const member = await currentMember();
  if (!member) return {};
  const sql = getSql();
  const rows = (await sql`
    SELECT event_id, status AS state FROM event_rsvp_requests WHERE member_id = ${member.id}
  `) as unknown as { event_id: string; state: "pending" | "accepted" | "waitlisted" | "declined" }[];
  return Object.fromEntries(rows.map((row) => [row.event_id, row.state]));
});

export const getMemberContentSubmissions = createServerFn({ method: "GET" }).handler(async () => {
  const member = await currentMember();
  if (!member) return [];
  const sql = getSql();
  return await sql`
    SELECT id, payload->>'eventTitle' AS "eventTitle", payload->>'type' AS type,
      payload->>'link' AS link, status, created_at AS "createdAt"
    FROM public_enquiries
    WHERE kind = 'content' AND payload->>'memberId' = ${member.id}
    ORDER BY created_at DESC
  `;
});

export const submitMemberContent = createServerFn({ method: "POST" })
  .validator((input: { eventId: string; type: string; link: string }) => input)
  .handler(async ({ data }) => {
    const member = await currentMember();
    if (!member) throw new Error("Sign in with an approved member account to submit content.");
    const eventId = String(data.eventId ?? "").trim();
    const type = String(data.type ?? "").trim();
    const link = String(data.link ?? "").trim();
    const allowedTypes = ["Story", "Reel", "Post", "TikTok", "YouTube", "Article", "Screenshot"];
    if (!eventId) throw new Error("Choose an event.");
    if (!allowedTypes.includes(type)) throw new Error("Choose a valid content type.");
    if (link.length > 2000) throw new Error("The link must be 2,000 characters or fewer.");
    let url: URL;
    try { url = new URL(link); } catch { throw new Error("Enter a valid link."); }
    if (!(["http:", "https:"].includes(url.protocol))) throw new Error("Enter a valid web link.");
    const sql = getSql();
    const events = await sql`SELECT title FROM events WHERE id = ${eventId} LIMIT 1` as unknown as { title: string }[];
    if (!events[0]) throw new Error("The selected event could not be found.");
    const id = randomBytes(16).toString("hex");
    const payload = { memberId: member.id, eventId, eventTitle: events[0].title, type, link };
    await sql`
      INSERT INTO public_enquiries (id, kind, name, contact, payload)
      VALUES (${id}, 'content', ${member.name}, ${member.email}, ${JSON.stringify(payload)}::jsonb)
    `;
    const delivery = await sendMemberEmail({
      to: enquiryAdminEmail(),
      subject: `Member content submitted: ${events[0].title}`,
      text: `Member: ${member.name} (${member.email})\nEvent: ${events[0].title}\nType: ${type}\nLink: ${link}\nReference: ${id}`,
      html: publicEnquiryEmail({ kind: "member content submission", name: member.name, email: member.email, fields: [
        { label: "Event", value: events[0].title }, { label: "Type", value: type }, { label: "Link", value: link }, { label: "Reference", value: id },
      ] }),
    });
    return { id, status: "new", adminEmailSent: delivery.sent };
  });

export const submitNewsletterSubscription = createServerFn({ method: "POST" })
  .validator((input: { email: string; consent: boolean }) => input)
  .handler(async ({ data }) => {
    const email = String(data.email ?? "").trim().toLowerCase();
    const emailError = getEmailValidationMessage(email);
    if (email.length > 254 || emailError) throw new Error(emailError || "Enter a valid email address.");
    if (data.consent !== true) throw new Error("Please agree to receive RSVP DXB email updates.");

    const sql = getSql();
    const unsubscribeToken = randomBytes(32).toString("hex");
    await sql`
      INSERT INTO newsletter_subscribers (email, active, consented_at, unsubscribe_token)
      VALUES (${email}, TRUE, NOW(), ${unsubscribeToken})
      ON CONFLICT (email) DO UPDATE
        SET active = TRUE, consented_at = NOW(), unsubscribe_token = ${unsubscribeToken}, updated_at = NOW()
    `;

    const siteUrl = String(process.env["PUBLIC_SITE_URL"] || "https://rsvpdxb.com").replace(/\/$/, "");
    const unsubscribeUrl = `${siteUrl}/unsubscribe?token=${unsubscribeToken}`;
    const [subscriberResult, adminResult] = await Promise.all([
      sendMemberEmail({
        to: email,
        subject: "You’re on the RSVP DXB list",
        text: `Thanks for subscribing to RSVP DXB. We’ll send you occasional updates about upcoming events, new openings, and last-minute offers.\n\nUnsubscribe at any time: ${unsubscribeUrl}\n\nYou can ignore this email if you did not sign up.`,
        html: newsletterConfirmationEmail(unsubscribeUrl),
      }),
      sendMemberEmail({
        to: adminNotificationEmail(),
        subject: "New RSVP DXB newsletter subscriber",
        text: `A visitor subscribed from the RSVP DXB website.\n\nSubscriber email: ${email}`,
        html: newsletterAdminEmail(email),
      }),
    ]);
    return { subscribed: true, confirmationEmailSent: subscriberResult.sent, adminEmailSent: adminResult.sent };
  });

export const unsubscribeNewsletter = createServerFn({ method: "POST" })
  .validator((input: { token: string }) => input)
  .handler(async ({ data }) => {
    const token = String(data.token ?? "").trim();
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("This unsubscribe link is invalid.");
    const sql = getSql();
    const rows = (await sql`
      UPDATE newsletter_subscribers
      SET active = FALSE, updated_at = NOW()
      WHERE unsubscribe_token = ${token} AND active = TRUE
      RETURNING email
    `) as unknown as { email: string }[];
    return { unsubscribed: rows.length > 0 };
  });

const enquiryAdminEmail = adminNotificationEmail;

export const submitHostEnquiry = createServerFn({ method: "POST" })
  .validator((input: {
    name: string;
    contact: string;
    date: string;
    guests: number;
    area: string;
    occasion: string;
    packageName: string;
  }) => input)
  .handler(async ({ data }) => {
    const name = String(data.name ?? "").trim();
    const contact = String(data.contact ?? "").trim();
    const date = String(data.date ?? "");
    const guests = Number(data.guests);
    const area = String(data.area ?? "").trim();
    const occasion = String(data.occasion ?? "").trim();
    const packageName = String(data.packageName ?? "").trim();
    const emailContact = !getEmailValidationMessage(contact);
    const phoneContact = /^\+?\d{8,15}$/.test(contact.replace(/[\s().-]/g, ""));
    const todayInDubai = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Dubai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const parsedDate = new Date(`${date}T00:00:00Z`);
    const isRealDate = Number.isFinite(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date;

    if (name.length < 2 || name.length > 120) throw new Error("Enter your name.");
    if (!emailContact && !phoneContact) throw new Error("Enter a valid email or international phone number.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isRealDate || date < todayInDubai) throw new Error("Choose a valid upcoming date.");
    if (!Number.isSafeInteger(guests) || guests < 5 || guests > 10_000) throw new Error("Enter a guest count between 5 and 10,000.");
    if (area.length > 120 || occasion.length < 2 || occasion.length > 120 || packageName.length < 2 || packageName.length > 120) {
      throw new Error("Check the occasion, area, and package details.");
    }

    const id = randomBytes(16).toString("hex");
    const payload = { date, guests, area, occasion, packageName };
    const sql = getSql();
    await sql`
      INSERT INTO public_enquiries (id, kind, name, contact, payload)
      VALUES (${id}, 'host', ${name}, ${contact}, ${JSON.stringify(payload)}::jsonb)
    `;
    const fields = [
      { label: "Name", value: name },
      { label: "Contact", value: contact },
      { label: "Date", value: date },
      { label: "Guests", value: String(guests) },
      { label: "Area", value: area || "Not provided" },
      { label: "Occasion", value: occasion },
      { label: "Package", value: packageName },
      { label: "Reference", value: id },
    ];
    const [adminDelivery, confirmationDelivery] = await Promise.all([
      sendMemberEmail({
        to: enquiryAdminEmail(),
        subject: `New hosting enquiry: ${occasion}`,
        text: fields.map(({ label, value }) => `${label}: ${value}`).join("\n"),
        html: publicEnquiryEmail({ kind: "hosting enquiry", name, email: contact, fields }),
      }),
      emailContact
        ? sendMemberEmail({
            to: contact,
            subject: "We received your RSVP DXB hosting enquiry",
            text: "Thank you for contacting RSVP DXB. Our team has received your hosting enquiry and will follow up shortly.",
            html: enquiryConfirmationEmail(name, "hosting"),
          })
        : Promise.resolve({ sent: false as const, reason: "not_configured" as const }),
    ]);
    return { saved: true, adminEmailSent: adminDelivery.sent, confirmationEmailSent: confirmationDelivery.sent };
  });

export const submitPressEnquiry = createServerFn({ method: "POST" })
  .validator((input: { name: string; outlet: string; email: string; enquiry: string }) => input)
  .handler(async ({ data }) => {
    const name = String(data.name ?? "").trim();
    const outlet = String(data.outlet ?? "").trim();
    const email = String(data.email ?? "").trim().toLowerCase();
    const enquiry = String(data.enquiry ?? "").trim();
    const emailError = getEmailValidationMessage(email);
    if (name.length < 2 || name.length > 120) throw new Error("Enter your name.");
    if (outlet.length < 2 || outlet.length > 180) throw new Error("Enter your outlet or organisation.");
    if (emailError) throw new Error(emailError);
    if (enquiry.length < 10 || enquiry.length > 3000) throw new Error("Enter an enquiry between 10 and 3,000 characters.");

    const id = randomBytes(16).toString("hex");
    const sql = getSql();
    await sql`
      INSERT INTO public_enquiries (id, kind, name, contact, payload)
      VALUES (${id}, 'press', ${name}, ${email}, ${JSON.stringify({ outlet, enquiry })}::jsonb)
    `;
    const fields = [
      { label: "Name", value: name },
      { label: "Outlet", value: outlet },
      { label: "Email", value: email },
      { label: "Enquiry", value: enquiry },
      { label: "Reference", value: id },
    ];
    const [adminDelivery, confirmationDelivery] = await Promise.all([
      sendMemberEmail({
        to: enquiryAdminEmail(),
        subject: `Press enquiry from ${name} (${outlet})`,
        text: fields.map(({ label, value }) => `${label}: ${value}`).join("\n\n"),
        html: publicEnquiryEmail({ kind: "press enquiry", name, email, fields }),
      }),
      sendMemberEmail({
        to: email,
        subject: "We received your RSVP DXB press enquiry",
        text: "Thank you for contacting RSVP DXB. Our press team has received your enquiry and will follow up shortly.",
        html: enquiryConfirmationEmail(name, "press"),
      }),
    ]);
    return { saved: true, adminEmailSent: adminDelivery.sent, confirmationEmailSent: confirmationDelivery.sent };
  });

export const requestPressAsset = createServerFn({ method: "POST" })
  .validator((input: { asset: string; email: string }) => input)
  .handler(async ({ data }) => {
    const asset = String(data.asset ?? "").trim();
    const email = String(data.email ?? "").trim().toLowerCase();
    if (asset.length < 3 || asset.length > 180) throw new Error("Choose a valid press asset.");
    const emailError = getEmailValidationMessage(email);
    if (emailError) throw new Error(emailError);

    const id = randomBytes(16).toString("hex");
    const sql = getSql();
    await sql`
      INSERT INTO public_enquiries (id, kind, name, contact, payload)
      VALUES (${id}, 'press_asset', 'Press asset request', ${email}, ${JSON.stringify({ asset })}::jsonb)
    `;
    const fields = [
      { label: "Requested asset", value: asset },
      { label: "Reply to", value: email },
      { label: "Reference", value: id },
    ];
    const [adminDelivery, confirmationDelivery] = await Promise.all([
      sendMemberEmail({
        to: enquiryAdminEmail(),
        subject: `Press asset request: ${asset}`,
        text: fields.map(({ label, value }) => `${label}: ${value}`).join("\n"),
        html: publicEnquiryEmail({ kind: "press asset request", name: asset, email, fields }),
      }),
      sendMemberEmail({
        to: email,
        subject: "We received your RSVP DXB press asset request",
        text: `Thank you. We received your request for: ${asset}. Our press team will follow up by email.`,
        html: enquiryConfirmationEmail("there", "press asset"),
      }),
    ]);
    return { saved: true, adminEmailSent: adminDelivery.sent, confirmationEmailSent: confirmationDelivery.sent };
  });

export const submitEventRsvpRequest = createServerFn({ method: "POST" })
  .validator((input: { eventId: string; track: Track; guestNames: string[]; deliverablesAgreed: boolean; referralCode?: string }) => input)
  .handler(async ({ data }) => {
    const member = await currentMember();
    if (!member) throw new Error("Sign in with an approved member account to RSVP.");
    if (!Array.isArray(data.guestNames) || data.guestNames.length > 2 || data.guestNames.some((name) => typeof name !== "string" || name.trim().length < 2 || name.trim().length > 120)) {
      throw new Error("Add the full name for each guest, up to two guests.");
    }
    const referralCode = String(data.referralCode ?? "").trim().slice(0, 100).replace(/[^a-zA-Z0-9_-]/g, "");
    if (!(["Media", "Creators", "Tastemakers", "Private Circle"] as string[]).includes(data.track) || data.track !== member.track) {
      throw new Error("Choose the audience track on your approved member profile.");
    }
    const sql = getSql();
    const events = (await sql`
      SELECT id, title, date::text AS date, end_date::text AS "endDate", time, venue, tracks, status, capacity, influencer_deliverables
      FROM events WHERE id = ${data.eventId} LIMIT 1
    `) as unknown as { id: string; title: string; date: string; endDate: string | null; time: string; venue: string; tracks: Track[]; status: string; capacity: number; influencer_deliverables: string }[];
    const event = events[0];
    const todayDubai = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
    if (!event || event.status !== "published" || (event.endDate || event.date) < todayDubai) throw new Error("This event is not accepting RSVP requests.");
    if (Number(event.capacity) <= 0) throw new Error("This event is not accepting member RSVPs. Please use its ticket or creator pass option if available.");
    const eventTracks = event.tracks ?? [];
    if (eventTracks.length > 0 && !eventTracks.includes(data.track)) throw new Error("This event is not open to your track.");
    if (data.track === "Creators" && event.influencer_deliverables.trim() && !data.deliverablesAgreed) {
      throw new Error("Please agree to the creator deliverables before submitting.");
    }
    const guestNames = data.guestNames.map((name) => name.trim());
    const rows = (await sql`
      INSERT INTO event_rsvp_requests (
        id, event_id, member_id, member_email, track, guest_names, deliverables_agreed, referral_code, status
      ) VALUES (
        ${`rsvp-${randomBytes(16).toString("hex")}`}, ${event.id}, ${member.id}, ${member.email},
        ${data.track}, ${guestNames}, ${data.track === "Creators" ? data.deliverablesAgreed : false}, ${referralCode}, 'pending'
      )
      ON CONFLICT (event_id, member_id) DO UPDATE SET
        track = EXCLUDED.track,
        guest_names = EXCLUDED.guest_names,
        deliverables_agreed = EXCLUDED.deliverables_agreed,
        referral_code = EXCLUDED.referral_code,
        status = 'pending', reviewed_at = NULL, reviewed_by = NULL,
        task_token_hash = NULL, task_status = 'not_required', task_submission = NULL, task_submitted_at = NULL,
        created_at = NOW(), updated_at = NOW()
      WHERE event_rsvp_requests.status = 'declined'
      RETURNING id, status
    `) as unknown as { id: string; status: "pending" }[];
    if (!rows[0]) {
      const existing = (await sql`
        SELECT status FROM event_rsvp_requests WHERE event_id = ${event.id} AND member_id = ${member.id} LIMIT 1
      `) as unknown as { status: string }[];
      throw new Error(existing[0] ? `You already have an RSVP request for this event (${existing[0].status}).` : "Your RSVP request could not be saved.");
    }
    const isCreatorTask = data.track === "Creators" && event.influencer_deliverables.trim() && data.deliverablesAgreed;
    const taskToken = isCreatorTask ? randomBytes(32).toString("base64url") : "";
    if (taskToken) {
      const taskTokenHash = createHash("sha256").update(taskToken).digest("hex");
      await sql`UPDATE event_rsvp_requests SET task_token_hash = ${taskTokenHash}, task_status = 'awaiting_submission', updated_at = NOW() WHERE id = ${rows[0].id}`;
    }
    const siteUrl = String(process.env["PUBLIC_SITE_URL"] || "https://www.rsvpdxb.com").replace(/\/$/, "");
    const taskPath = taskToken ? `/creator-task/${taskToken}` : "";
    const taskUrl = taskPath ? `${siteUrl}/signin?redirect=${encodeURIComponent(taskPath)}` : "";
    const details = [event.date, event.time, event.venue].filter(Boolean).join(" · ");
    const message = `Thank you for your RSVP request to ${event.title}. Our team is reviewing your profile. A request does not guarantee a place; we will email you when a decision is made.${details ? ` Event details: ${details}.` : ""}${isCreatorTask ? ` Your agreed creator deliverables are: ${event.influencer_deliverables}. Please submit your work using the button below.` : ""}`;
    const delivery = await sendMemberEmail({
      to: member.email,
      subject: `RSVP request received · ${event.title}`,
      text: `Hello ${member.name},\n\n${message}\n\nWarm regards,\nThe RSVP DXB team`,
      html: isCreatorTask
        ? memberEmailHtml(member.name, message, { actionLabel: "Complete your task", actionUrl: taskUrl })
        : memberEmailHtml(member.name, message),
    });
    return { status: "pending" as const, emailSent: delivery.sent };
  });

export const getCreatorTask = createServerFn({ method: "GET" })
  .validator((input: { token: string }) => input)
  .handler(async ({ data }) => {
    const token = String(data.token ?? "").trim();
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
    const member = await currentMember();
    if (!member) return { requiresSignIn: true as const };
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const sql = getSql();
    const rows = await sql`
      SELECT r.id AS "requestId", r.task_status AS "taskStatus", r.task_submission AS "submission",
        r.task_submitted_at AS "submittedAt", e.title AS "eventTitle", e.date::text AS date,
        e.time, e.venue, e.influencer_deliverables AS deliverables
      FROM event_rsvp_requests r JOIN events e ON e.id = r.event_id
      WHERE r.task_token_hash = ${tokenHash} AND r.member_id = ${member.id} AND r.track = 'Creators' AND r.deliverables_agreed = TRUE
      LIMIT 1
    ` as unknown as { requestId: string; taskStatus: string; submission: string | null; submittedAt: string | null; eventTitle: string; date: string; time: string; venue: string; deliverables: string }[];
    return rows[0] ?? null;
  });

export const submitCreatorTask = createServerFn({ method: "POST" })
  .validator((input: { token: string; submission: string }) => input)
  .handler(async ({ data }) => {
    const token = String(data.token ?? "").trim();
    const submission = String(data.submission ?? "").trim();
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw new Error("This task link is invalid.");
    if (submission.length < 3 || submission.length > 5000) throw new Error("Add a link or note (up to 5,000 characters).");
    const member = await currentMember();
    if (!member) throw new Error("Sign in to your RSVP DXB account to submit this task.");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const sql = getSql();
    const rows = await sql`
      UPDATE event_rsvp_requests SET task_submission = ${submission}, task_status = 'submitted', task_submitted_at = NOW(), updated_at = NOW()
      WHERE task_token_hash = ${tokenHash} AND member_id = ${member.id} AND track = 'Creators' AND deliverables_agreed = TRUE
      RETURNING id
    `;
    if (!rows[0]) throw new Error("This task link is invalid or no longer available.");
    return { submitted: true };
  });

export const submitEventTicketInquiry = createServerFn({ method: "POST" })
  .validator((input: { eventId: string; name: string; email: string; phone: string; instagramHandle?: string; instagramFollowers?: string; creatorAddress?: string; requestType?: "ticket" | "creator_pass" }) => input)
  .handler(async ({ data }) => {
    const eventId = String(data.eventId ?? "").trim().slice(0, 180);
    const name = String(data.name ?? "").trim().slice(0, 120);
    const email = String(data.email ?? "").trim().toLowerCase().slice(0, 254);
    const phone = String(data.phone ?? "").trim().replace(/[^+\d]/g, "").slice(0, 24);
    const instagramHandle = String(data.instagramHandle ?? "").trim().replace(/^@/, "").slice(0, 100);
    const instagramFollowers = String(data.instagramFollowers ?? "").trim().slice(0, 40);
    const creatorAddress = String(data.creatorAddress ?? "").trim().slice(0, 500);
    const requestType = data.requestType === "creator_pass" ? "creator_pass" : "ticket";
    if (name.length < 2) throw new Error("Enter your name so our team knows who to contact.");
    if (!/^\+?\d{7,15}$/.test(phone)) throw new Error("Enter a valid phone number with country code.");
    if (requestType === "creator_pass" && !email) throw new Error("Enter your email address.");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Enter a valid email address.");
    if (requestType === "creator_pass" && !instagramHandle) throw new Error("Enter your Instagram handle.");
    if (requestType === "creator_pass" && !instagramFollowers) throw new Error("Enter your Instagram follower count.");
    if (requestType === "creator_pass" && !creatorAddress) throw new Error("Enter your address.");

    const sql = getSql();
    const events = (await sql`
      SELECT id, title FROM events
      WHERE id = ${eventId} AND status = 'published'
        AND (date IS NULL OR date >= (NOW() AT TIME ZONE 'Asia/Dubai')::date)
        AND (
          ${requestType} = 'creator_pass'
          OR (
            ${requestType} = 'ticket'
            AND (application_deadline IS NULL OR application_deadline >= (NOW() AT TIME ZONE 'Asia/Dubai')::date)
            AND (COALESCE(ticket_url, '') <> '' OR COALESCE(reservation_phone, '') <> '')
          )
        )
      LIMIT 1
    `) as unknown as { id: string; title: string }[];
    const event = events[0];
    if (!event) throw new Error("Ticket inquiries are not open for this event.");

    const recent = await sql`
      SELECT id FROM event_ticket_inquiries
      WHERE event_id = ${event.id} AND phone = ${phone} AND request_type = ${requestType}
        AND status IN ('pending', 'accepted', 'waitlisted')
        AND created_at > NOW() - INTERVAL '10 minutes'
      LIMIT 1
    `;
    if (recent.length) throw new Error("We already received your request. Our team will be in touch shortly.");

    const rows = (await sql`
      INSERT INTO event_ticket_inquiries (id, event_id, full_name, email, phone, request_type, instagram_handle, instagram_followers, creator_address)
      VALUES (${`ticket-inquiry-${randomBytes(16).toString("hex")}`}, ${event.id}, ${name}, ${email}, ${phone}, ${requestType}, ${requestType === "creator_pass" ? instagramHandle : ""}, ${requestType === "creator_pass" ? instagramFollowers : ""}, ${requestType === "creator_pass" ? creatorAddress : ""})
      RETURNING id
    `) as unknown as { id: string }[];
    if (!rows[0]) throw new Error("We could not save your request. Please try again.");
    return { submitted: true as const, eventTitle: event.title };
  });

export type GuestInvitationView = {
  guestName: string;
  eventId: string;
  eventTitle: string;
  brand: string;
  date: string;
  time: string;
  venue: string;
  area: string;
  dressCode: string;
  tableNo: string;
  status: "pending" | "accepted" | "declined";
  plusOnes: number;
};

export const getGuestInvitation = createServerFn({ method: "GET" })
  .validator((token: string) => token)
  .handler(async ({ data: token }) => {
    if (!/^[A-Za-z0-9_-]{32,100}$/.test(token)) return null;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const sql = getSql();
    const rows = (await sql`
      SELECT g.guest_name AS "guestName", g.event_id AS "eventId",
        e.title AS "eventTitle", e.brand, to_char(e.date, 'YYYY-MM-DD') AS date,
        e.time, e.venue, e.area, e.dress_code AS "dressCode", g.table_no AS "tableNo",
        g.status, g.plus_ones AS "plusOnes"
      FROM guest_invitations g JOIN events e ON e.id = g.event_id
      WHERE g.token_hash = ${tokenHash} AND e.status IN ('published', 'closed')
      LIMIT 1
    `) as unknown as GuestInvitationView[];
    return rows[0] ?? null;
  });

export const respondToGuestInvitation = createServerFn({ method: "POST" })
  .validator((input: { token: string; attending: boolean; plusOnes: number }) => input)
  .handler(async ({ data }) => {
    if (!/^[A-Za-z0-9_-]{32,100}$/.test(data.token)) throw new Error("This invitation link is invalid.");
    if (typeof data.attending !== "boolean" || !Number.isInteger(data.plusOnes) || data.plusOnes < 0 || data.plusOnes > 2) {
      throw new Error("Choose a valid RSVP response.");
    }
    if (!data.attending && data.plusOnes !== 0) throw new Error("A declined invitation cannot include guests.");
    const tokenHash = createHash("sha256").update(data.token).digest("hex");
    const sql = getSql();
    const rows = (await sql`
      UPDATE guest_invitations g
      SET status = ${data.attending ? "accepted" : "declined"},
          plus_ones = ${data.attending ? data.plusOnes : 0}, responded_at = now()
      FROM events e
      WHERE g.event_id = e.id AND g.token_hash = ${tokenHash}
        AND e.status = 'published'
      RETURNING g.status, g.plus_ones AS "plusOnes"
    `) as unknown as { status: "accepted" | "declined"; plusOnes: number }[];
    if (!rows[0]) throw new Error("This invitation is unavailable or RSVPs are closed.");
    return rows[0];
  });

async function sendApplicationWelcomeWhatsApp(name: string, phone: string): Promise<boolean> {
  const accessToken = process.env["WHATSAPP_ACCESS_TOKEN"]?.trim();
  const phoneNumberId = process.env["WHATSAPP_PHONE_NUMBER_ID"]?.trim();
  const apiVersion = process.env["WHATSAPP_GRAPH_API_VERSION"]?.trim();
  const templateName = process.env["WHATSAPP_WELCOME_TEMPLATE_NAME"]?.trim();
  const language = process.env["WHATSAPP_TEMPLATE_LANGUAGE"]?.trim() || "en_US";
  if (!accessToken || !phoneNumberId || !apiVersion || !templateName || !/^v\d+\.\d+$/.test(apiVersion)) {
    return false;
  }

  try {
    const response = await fetch(
      `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: phone.replace(/\D/g, ""),
          type: "template",
          template: {
            name: templateName,
            language: { code: language },
            components: [{ type: "body", parameters: [{ type: "text", text: name }] }],
          },
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) {
      console.error("WhatsApp welcome message was not accepted", response.status);
      return false;
    }
    return true;
  } catch (error) {
    console.error("Could not reach WhatsApp Cloud API", error instanceof Error ? error.name : "Unknown error");
    return false;
  }
}

export const submitApplication = createServerFn({ method: "POST" })
  .validator((input: { name: string; email: string; password: string; track: Track; city: string; detail: string; instagramProfile: string; instagramFollowers: string; mobile: string; mobileCountryCode: string; whatsappOptIn: boolean; outlet: string; applicationRole: string; platform: string; allProfiles: string }) => input)
  .handler(async ({ data }) => {
    const name = data.name.trim();
    const email = data.email.trim().toLowerCase();
    const password = data.password;
    if (name.length < 2 || name.length > 120) throw new Error("Enter your full name.");
    const emailError = getEmailValidationMessage(email);
    if (emailError) throw new Error(emailError);
    if (!isValidPassword(password)) throw new Error("Password must be at least 8 characters and include an uppercase letter, a number, and a special character.");
    if (!["Media", "Creators", "Tastemakers", "Private Circle"].includes(data.track)) throw new Error("Choose a valid membership track.");
    const submittedProfile = String(data.instagramProfile ?? "").trim();
    const urlMatch = submittedProfile.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([a-zA-Z0-9._]{1,30})\/?$/i);
    const handleMatch = submittedProfile.match(/^@?([a-zA-Z0-9._]{1,30})$/);
    const instagramHandle = urlMatch?.[1] ?? handleMatch?.[1];
    if (!instagramHandle || instagramHandle.startsWith(".") || instagramHandle.endsWith(".")) {
      throw new Error("Enter a valid Instagram profile or username.");
    }
    const followerCount = String(data.instagramFollowers ?? "").trim();
    if (!/^\d{1,10}$/.test(followerCount)) {
      throw new Error("Enter your Instagram follower count as a whole number.");
    }
    // Store the follower count as a number on the member profile.
    const followers = followerCount;
    const profileUrl = `https://www.instagram.com/${instagramHandle}/`;
    const handle = `@${instagramHandle}`;
    const mobileInput = String(data.mobile ?? "").trim();
    const mobile = mobileInput ? normalizeWhatsAppNumber(mobileInput, data.mobileCountryCode) : "";
    const whatsappOptIn = data.whatsappOptIn === true;
    if (mobileInput && !mobile) {
      throw new Error("Enter a valid WhatsApp number, such as +971 50 123 4567.");
    }
    if (whatsappOptIn && !mobile) {
      throw new Error("Enter a valid WhatsApp number to receive the welcome message.");
    }
    const outlet = String(data.outlet ?? "").trim().slice(0, 180);
    const applicationRole = String(data.applicationRole ?? "").trim().slice(0, 180);
    const platform = String(data.platform ?? "Instagram").trim().slice(0, 80) || "Instagram";
    const allProfiles = String(data.allProfiles ?? "").trim().slice(0, 1000);
    const detail = data.detail.trim().slice(0, 1000);
    const sql = getSql();
    const existingMember = await sql`SELECT id FROM members WHERE lower(email) = ${email} LIMIT 1`;
    if (existingMember.length) throw new Error("An account for this email already exists. Please sign in.");
    const passwordHash = await hashPassword(password);
    const rows = (await sql`
      WITH new_member AS (
        INSERT INTO members (
          name, email, track, source_track, rank, points, events, city, profile_url,
          handle, platform, followers, mobile, outlet, member_role, all_profiles,
          status, joined, password_hash
        )
        VALUES (
          ${name}, ${email}, ${data.track}, ${data.track}, 'Bronze', 10, 0,
          ${data.city.trim().slice(0, 100) || "Dubai"}, ${profileUrl}, ${handle},
          ${platform}, ${Number.parseInt(followers, 10) || 0}, ${mobile}, ${outlet},
          ${applicationRole}, ${allProfiles}, 'approved', CURRENT_DATE, ${passwordHash}
        )
        ON CONFLICT (email) DO NOTHING
        RETURNING id, name, email
      ), resolved_application AS (
        UPDATE applications
        SET status = 'approved', password_hash = ${passwordHash}, updated_at = now()
        WHERE lower(email) = ${email} AND status = 'pending'
          AND EXISTS (SELECT 1 FROM new_member)
        RETURNING id
      )
      SELECT id, name, email FROM new_member
    `) as unknown as { id: string; name: string; email: string }[];
    const member = rows[0];
    if (!member) throw new Error("An account for this email already exists. Please sign in.");
    const signInUrl = `${(process.env["PUBLIC_SITE_URL"] || "https://www.rsvpdxb.com").replace(/\/$/, "")}/signin`;
    const [customerEmailResult, whatsappSent] = await Promise.all([
      sendMemberEmail({
        to: member.email,
        subject: "Your RSVP DXB account is ready",
        text: `Hi ${member.name},\n\nYour RSVP DXB member account is ready. Sign in with ${member.email} and the password you created to see your invitations and member benefits.\n\n${signInUrl}\n\nTeam RSVP DXB`,
        html: memberWelcomeEmail(member.name, data.track, signInUrl),
      }),
      whatsappOptIn ? sendApplicationWelcomeWhatsApp(member.name, mobile) : Promise.resolve(false),
    ]);
    return {
      id: member.id,
      status: "approved" as const,
      emailSent: customerEmailResult.sent,
      whatsappSent,
    };
  });

export const getMemberSession = createServerFn({ method: "GET" }).handler(async () => {
  const member = await currentMember();
  return member ? { ...member, signedIn: true as const, approved: true as const } : null;
});

export const updateMemberProfile = createServerFn({ method: "POST" })
  .validator((input: { name: string; city: string; mobile: string; instagram: string; followers: string }) => input)
  .handler(async ({ data }) => {
    const member = await currentMember();
    if (!member) throw new Error("Sign in to update your profile.");

    const name = data.name.trim().slice(0, 120);
    const city = data.city.trim().slice(0, 100);
    const digits = data.mobile.replace(/\D/g, "");
    const mobile = `${data.mobile.trim().startsWith("+") ? "+" : ""}${digits}`;
    const instagram = data.instagram.trim().replace(/^@+/, "").slice(0, 100);
    const followers = Number(data.followers.replace(/[ ,]/g, ""));

    if (!name) throw new Error("Enter your name.");
    if (!city) throw new Error("Enter your city.");
    if (digits.length < 8 || digits.length > 15) throw new Error("Enter a WhatsApp number with 8 to 15 digits, including the country code.");
    if (!Number.isSafeInteger(followers) || followers < 0) throw new Error("Enter a valid follower count.");

    const profileUrl = instagram ? `https://www.instagram.com/${encodeURIComponent(instagram)}/` : "";
    const sql = getSql();
    const rows = (await sql`
      UPDATE members
      SET name = ${name}, city = ${city}, mobile = ${mobile}, handle = ${instagram},
          profile_url = ${profileUrl}, followers = ${followers}
      WHERE id = ${member.id} AND status = 'approved'
      RETURNING id, name, email, track, points, rank, city, mobile, handle, followers
    `) as unknown as { id: string; name: string; email: string; track: Track; points: number; rank: string; city: string; mobile: string; handle: string; followers: number }[];
    if (!rows[0]) throw new Error("Your member profile could not be found.");
    return rows[0];
  });

export const requestMemberPasswordReset = createServerFn({ method: "POST" })
  .validator((input: { email: string }) => input)
  .handler(async ({ data }) => {
    const email = data.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new Error("Enter a valid email address.");
    }

    const sql = getSql();
    const members = (await sql`
      SELECT id, name, email FROM members
      WHERE lower(email) = ${email} AND status = 'approved'
      LIMIT 1
    `) as unknown as { id: string; name: string; email: string }[];
    const member = members[0];
    if (!member) return { ok: true };

    // Limit reset email requests to one per member per minute.
    const recent = await sql`
      SELECT 1 FROM member_password_resets
      WHERE member_id = ${member.id} AND created_at > now() - interval '1 minute'
      LIMIT 1
    `;
    if (recent.length) return { ok: true };

    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await sql`DELETE FROM member_password_resets WHERE member_id = ${member.id}`;
    await sql`
      INSERT INTO member_password_resets (token_hash, member_id, expires_at)
      VALUES (${tokenHash}, ${member.id}, now() + interval '30 minutes')
    `;

    const siteUrl = (process.env["PUBLIC_SITE_URL"] || "https://d25iiefhi451d5.cloudfront.net").replace(/\/$/, "");
    const resetUrl = `${siteUrl}/reset-password?token=${token}`;
    const delivery = await sendMemberEmail({
      to: member.email,
      from: process.env["RSVP_PASSWORD_RESET_FROM"] || "RSVP DXB <noreply@rsvpdxb.com>",
      subject: "Reset your RSVP DXB password",
      text: `Hello ${member.name},\n\nWe received a request to reset your RSVP DXB member password. Open this link within 30 minutes to choose a new password. It can be used once:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.\n\nThe RSVP DXB team`,
      html: memberPasswordResetEmail(member.name, resetUrl),
    });
    if (!delivery.sent) {
      await sql`DELETE FROM member_password_resets WHERE token_hash = ${tokenHash}`;
      console.error("Member password reset email could not be sent", delivery.reason);
    }

    // Always return the same response so the endpoint does not reveal account existence.
    return { ok: true };
  });

export const resetMemberPassword = createServerFn({ method: "POST" })
  .validator((input: { token: string; password: string }) => input)
  .handler(async ({ data }) => {
    if (!/^[a-f0-9]{64}$/i.test(data.token)) throw new Error("This reset link is invalid or expired. Request a new one.");
    if (!isValidPassword(data.password)) throw new Error("Password must be at least 8 characters and include an uppercase letter, a number, and a special character.");
    const tokenHash = createHash("sha256").update(data.token).digest("hex");
    const passwordHash = await hashPassword(data.password);
    const sql = getSql();
    const rows = (await sql`
      WITH consumed AS (
        DELETE FROM member_password_resets
        WHERE token_hash = ${tokenHash} AND expires_at > now()
        RETURNING member_id
      ), changed AS (
        UPDATE members
        SET password_hash = ${passwordHash}
        FROM consumed
        WHERE members.id = consumed.member_id AND members.status = 'approved'
        RETURNING members.id
      ), revoked AS (
        DELETE FROM member_sessions WHERE member_id IN (SELECT id FROM changed)
        RETURNING member_id
      )
      SELECT id FROM changed
    `) as unknown as { id: string }[];
    if (!rows[0]) throw new Error("This reset link is invalid or expired. Request a new one.");
    await sql`DELETE FROM member_password_resets WHERE member_id = ${rows[0].id}`;
    return { ok: true };
  });

export const signInMember = createServerFn({ method: "POST" })
  .validator((input: { email: string; password: string }) => input)
  .handler(async ({ data }) => {
    const email = data.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !data.password || data.password.length > 200) {
      throw new Error("Email or password is incorrect.");
    }
    const sql = getSql();
    const rows = (await sql`
      SELECT id, name, email, track, points, rank, city, password_hash
      FROM members WHERE lower(email) = ${email} AND status = 'approved' LIMIT 1
    `) as unknown as { id: string; name: string; email: string; track: Track; points: number; rank: string; city: string; password_hash: string | null }[];
    const member = rows[0];
    if (!member || !member.password_hash || !(await passwordMatches(data.password, member.password_hash))) {
      const pending = await sql`SELECT id FROM applications WHERE lower(email) = ${email} AND status = 'pending' LIMIT 1`;
      if (pending.length) throw new Error("Finish creating your RSVP DXB account from Register, then sign in with the password you choose.");
      throw new Error("Email or password is incorrect.");
    }
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await sql`
      INSERT INTO member_sessions (token_hash, member_id, expires_at)
      VALUES (${tokenHash}, ${member.id}, now() + (${SESSION_DURATION_SECONDS} * interval '1 second'))
    `;
    const secure = process.env["NODE_ENV"] === "production" ? "; Secure" : "";
    setResponseHeader("Set-Cookie", `${MEMBER_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DURATION_SECONDS}${secure}`);
    return { id: member.id, name: member.name, email: member.email, track: member.track, points: member.points, rank: member.rank, city: member.city, signedIn: true as const, approved: true as const };
  });

export const signOutMember = createServerFn({ method: "POST" }).handler(async () => {
  const token = cookieValue(MEMBER_COOKIE);
  if (token) {
    const sql = getSql();
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await sql`DELETE FROM member_sessions WHERE token_hash = ${tokenHash}`;
  }
  setResponseHeader("Set-Cookie", `${MEMBER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  return { ok: true };
});

