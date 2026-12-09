-- 0016: customer media is kept as a link only (owner's order 2026-11-23, DESIGN §12).
--
-- Until now the worker downloaded customer images from LINE into ATTACHMENTS_DIR and this table
-- (0004) held what we knew about each file; the files were deleted 90 days later. From now on no
-- file is downloaded or stored by us. The "link" is what LINE already gave us:
--
--   ticket_message.line_message_id      image, video, audio, file (0008, set for every customer message)
--   line_raw_events.payload.message     packageId + stickerId of a sticker, fileName / fileSize of a
--                                       file, contentProvider of an image / video from outside LINE
--
-- Staff open media through GET /api/messages/{id}/media: the backend checks the store, asks LINE
-- with the store's token and streams the answer to the browser without writing it to disk. LINE
-- keeps content only for a while (it does not say how long): after that the web shows "LINE
-- deleted this file". The files that were stored are deleted by hand together with this
-- migration (owner's order, same day); this table goes with them.

DROP TABLE attachments;
