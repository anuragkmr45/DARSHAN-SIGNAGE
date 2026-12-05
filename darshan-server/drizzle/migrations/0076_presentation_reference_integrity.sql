-- Preserve legacy orphan rows without trusting them as valid new references.
-- NOT VALID still checks every new/changed reference and parent deletion.
-- No orphan sweep or history/media deletion is performed here.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='presentation_items_presentation_fk' AND conrelid='presentation_items'::regclass) THEN
    ALTER TABLE presentation_items ADD CONSTRAINT presentation_items_presentation_fk
      FOREIGN KEY (presentation_id) REFERENCES presentations(id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='presentation_slot_items_presentation_fk' AND conrelid='presentation_slot_items'::regclass) THEN
    ALTER TABLE presentation_slot_items ADD CONSTRAINT presentation_slot_items_presentation_fk
      FOREIGN KEY (presentation_id) REFERENCES presentations(id) ON DELETE CASCADE NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='schedule_items_presentation_fk' AND conrelid='schedule_items'::regclass) THEN
    ALTER TABLE schedule_items ADD CONSTRAINT schedule_items_presentation_fk
      FOREIGN KEY (presentation_id) REFERENCES presentations(id) ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;
