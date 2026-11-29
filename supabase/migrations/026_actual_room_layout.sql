-- Migration 026: the hostel's real room and bed layout
--
--   Floor 2  201–219  single rooms (one bed, A); 204 is three sharing (A, B, C); 217–219 are AC
--   Floor 3  301–319  twin sharing (A, B); 304 and 307 are three sharing (A, B, C)
--   Flats    A–J      4 sharing, beds 1–4. Flats A and F have two rooms, the others three.
--
-- The seed data had floors 2 and 3 the other way round. The live project was already corrected
-- by hand, so there this changes nothing; it exists so a fresh setup ends up with the same layout.
-- Beds a resident has ever held are never deleted. Safe to run more than once.

INSERT INTO room_types (name, beds_per_room, rent_per_head, has_attached_toilet)
SELECT 'Three Sharing', 3, 8000, TRUE
 WHERE NOT EXISTS (SELECT 1 FROM room_types WHERE beds_per_room = 3);

DO $$
DECLARE
  v_single UUID := (SELECT id FROM room_types WHERE beds_per_room = 1 ORDER BY created_at LIMIT 1);
  v_twin   UUID := (SELECT id FROM room_types WHERE beds_per_room = 2 ORDER BY created_at LIMIT 1);
  v_three  UUID := (SELECT id FROM room_types WHERE beds_per_room = 3 ORDER BY created_at LIMIT 1);
  v_four   UUID := (SELECT id FROM room_types WHERE beds_per_room = 4 ORDER BY created_at LIMIT 1);
  v_room   UUID;
  v_flat   UUID;
  v_type   UUID;
  v_labels TEXT[];
  v_no     TEXT;
  n        INTEGER;
  f        RECORD;
  lbl      TEXT;
BEGIN
  IF v_single IS NULL OR v_twin IS NULL OR v_three IS NULL OR v_four IS NULL THEN
    RAISE EXCEPTION 'Room types for 1, 2, 3 and 4 beds must exist before the layout can be applied';
  END IF;

  CREATE TEMP TABLE wanted_rooms (room_no TEXT PRIMARY KEY, room_type_id UUID, flat_id UUID, floor INTEGER, has_ac BOOLEAN, labels TEXT[]) ON COMMIT DROP;

  FOR n IN 201..219 LOOP
    INSERT INTO wanted_rooms VALUES (n::TEXT, CASE WHEN n = 204 THEN v_three ELSE v_single END, NULL, 2, n IN (217, 218, 219),
      CASE WHEN n = 204 THEN ARRAY['A', 'B', 'C'] ELSE ARRAY['A'] END);
  END LOOP;
  FOR n IN 301..319 LOOP
    INSERT INTO wanted_rooms VALUES (n::TEXT, CASE WHEN n IN (304, 307) THEN v_three ELSE v_twin END, NULL, 3, FALSE,
      CASE WHEN n IN (304, 307) THEN ARRAY['A', 'B', 'C'] ELSE ARRAY['A', 'B'] END);
  END LOOP;
  FOR f IN SELECT code, CASE WHEN code IN ('A', 'F') THEN 2 ELSE 3 END AS room_count
             FROM unnest(ARRAY['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']) AS code LOOP
    SELECT id INTO v_flat FROM flats WHERE code = f.code;
    IF v_flat IS NULL THEN
      INSERT INTO flats (code, bhk, floor) VALUES (f.code, f.room_count, 1) RETURNING id INTO v_flat;
    END IF;
    FOR n IN 1..f.room_count LOOP
      INSERT INTO wanted_rooms VALUES (f.code || n, v_four, v_flat, COALESCE((SELECT floor FROM flats WHERE id = v_flat), 1), FALSE, ARRAY['1', '2', '3', '4']);
    END LOOP;
  END LOOP;

  -- Flat beds were lettered A–D in the seed; they are numbered 1–4
  UPDATE beds b SET bed_label = CASE b.bed_label WHEN 'A' THEN '1' WHEN 'B' THEN '2' WHEN 'C' THEN '3' ELSE '4' END
    FROM rooms r
   WHERE r.id = b.room_id AND r.flat_id IS NOT NULL AND b.bed_label IN ('A', 'B', 'C', 'D')
     AND NOT EXISTS (SELECT 1 FROM beds x WHERE x.room_id = r.id AND x.bed_label IN ('1', '2', '3', '4'));

  FOR v_no, v_type, v_flat, n, v_labels IN SELECT room_no, room_type_id, flat_id, floor, labels FROM wanted_rooms ORDER BY room_no LOOP
    SELECT id INTO v_room FROM rooms WHERE room_no = v_no;
    IF v_room IS NULL THEN
      INSERT INTO rooms (room_no, room_type_id, flat_id, floor) VALUES (v_no, v_type, v_flat, n) RETURNING id INTO v_room;
    ELSE
      UPDATE rooms SET room_type_id = v_type, flat_id = v_flat, floor = n, is_active = TRUE
       WHERE id = v_room AND (room_type_id IS DISTINCT FROM v_type OR flat_id IS DISTINCT FROM v_flat OR floor IS DISTINCT FROM n OR NOT is_active);
    END IF;
    UPDATE rooms SET has_ac = w.has_ac FROM wanted_rooms w WHERE w.room_no = v_no AND rooms.id = v_room AND rooms.flat_id IS NULL AND rooms.has_ac IS DISTINCT FROM w.has_ac;

    FOREACH lbl IN ARRAY v_labels LOOP
      INSERT INTO beds (room_id, bed_label, status) VALUES (v_room, lbl, 'available') ON CONFLICT (room_id, bed_label) DO NOTHING;
    END LOOP;
    -- Beds this room no longer has: removed when nobody ever held them, otherwise taken out of use
    DELETE FROM beds b WHERE b.room_id = v_room AND NOT (b.bed_label = ANY (v_labels))
       AND NOT EXISTS (SELECT 1 FROM residents res WHERE res.bed_id = b.id);
    UPDATE beds b SET status = 'maintenance' WHERE b.room_id = v_room AND NOT (b.bed_label = ANY (v_labels))
       AND b.status = 'available';
  END LOOP;
END;
$$;
