-- 0017: ticket_message.media, what the staff web needs to show a customer's media (STRUCTURE_UX 9.3,
-- owner's "ทำเลย" 2026-11-23). 0016 read these fields from line_raw_events.payload; from now on
-- they are kept on the message itself, so showing media no longer depends on the raw event.
--
-- Only these keys, and only for customer messages (app/services/media.media_fields writes the same
-- shape for new messages):
--   provider               contentProvider.type of an image / video / audio: "line" | "external"
--                          (the URL of "external" content is NOT kept: nobody opens it, DESIGN §12)
--   duration_ms            video / audio
--   file_name, file_size   file (name cut to 255 characters)
--   package_id, sticker_id, sticker_resource_type, keywords (at most 20, each cut to 50)   sticker
--   location {title (200), address (300), latitude (-90..90), longitude (-180..180)}      location
--
-- The content itself is never stored: images, video, audio and files stay at LINE
-- (ticket_message.line_message_id is the link, migration 0016).
-- ⚠ location = where the customer is or wants delivery: personal data (PDPA), shown to the staff
-- of that store only, never logged.

ALTER TABLE ticket_message
    ADD COLUMN media jsonb,
    ADD CONSTRAINT ticket_message_media_check
        CHECK (media IS NULL OR (sender_type = 'customer' AND jsonb_typeof(media) = 'object'));

COMMENT ON COLUMN ticket_message.media IS
    'customer media fields from the LINE event (0017): provider, duration_ms, file_name, file_size, sticker ids, location; never the content or an external URL';

-- existing customer media messages, from their stored LINE event
UPDATE ticket_message m
SET media = jsonb_strip_nulls(jsonb_build_object(
    'provider', CASE WHEN m.message_type IN ('image', 'video', 'audio')
                      AND e.msg -> 'contentProvider' ->> 'type' IN ('line', 'external')
                     THEN e.msg -> 'contentProvider' -> 'type' END,
    'duration_ms', CASE WHEN m.message_type IN ('video', 'audio') AND jsonb_typeof(e.msg -> 'duration') = 'number'
                        THEN e.msg -> 'duration' END,
    'file_name', CASE WHEN m.message_type = 'file' THEN to_jsonb(left(e.msg ->> 'fileName', 255)) END,
    'file_size', CASE WHEN m.message_type = 'file' AND jsonb_typeof(e.msg -> 'fileSize') = 'number'
                      THEN e.msg -> 'fileSize' END,
    'package_id', CASE WHEN m.message_type = 'sticker' AND e.msg ->> 'packageId' ~ '^[0-9]{1,32}$'
                       THEN e.msg -> 'packageId' END,
    'sticker_id', CASE WHEN m.message_type = 'sticker' AND e.msg ->> 'stickerId' ~ '^[0-9]{1,32}$'
                       THEN e.msg -> 'stickerId' END,
    'sticker_resource_type', CASE WHEN m.message_type = 'sticker'
                                  THEN to_jsonb(left(e.msg ->> 'stickerResourceType', 40)) END,
    'keywords', CASE WHEN m.message_type = 'sticker' AND jsonb_typeof(e.msg -> 'keywords') = 'array'
                     THEN (SELECT jsonb_agg(left(k, 50))
                           FROM (SELECT k FROM jsonb_array_elements_text(e.msg -> 'keywords') AS t(k) LIMIT 20) x) END,
    'location', CASE WHEN m.message_type = 'location' THEN jsonb_strip_nulls(jsonb_build_object(
        'title', to_jsonb(left(e.msg ->> 'title', 200)),
        'address', to_jsonb(left(e.msg ->> 'address', 300)),
        'latitude', CASE WHEN jsonb_typeof(e.msg -> 'latitude') = 'number'
                          AND (e.msg ->> 'latitude')::float8 BETWEEN -90 AND 90 THEN e.msg -> 'latitude' END,
        'longitude', CASE WHEN jsonb_typeof(e.msg -> 'longitude') = 'number'
                           AND (e.msg ->> 'longitude')::float8 BETWEEN -180 AND 180 THEN e.msg -> 'longitude' END)) END))
FROM (SELECT id, payload -> 'message' AS msg FROM line_raw_events) e
WHERE e.id = m.raw_event_id
  AND m.sender_type = 'customer'
  AND m.message_type IN ('image', 'video', 'audio', 'file', 'sticker', 'location');
