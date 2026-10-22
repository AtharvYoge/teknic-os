-- Logo layout, logo crop and item-description text size. Additive: existing rows keep the
-- current layout (logos stacked, English first; descriptions at 100 %).

-- Where each logo sits in the 70 x 40 mm logo area of the header, as JSON
-- {"xMm":int,"yMm":int,"heightMm":int}. NULL: the standard stacked position.
ALTER TABLE companies ADD COLUMN logo_placement_en TEXT CHECK (logo_placement_en IS NULL OR json_valid(logo_placement_en));
ALTER TABLE companies ADD COLUMN logo_placement_mr TEXT CHECK (logo_placement_mr IS NULL OR json_valid(logo_placement_mr));

-- Size of the item description text under each item name, percent of the standard size.
ALTER TABLE companies ADD COLUMN description_scale_percent INTEGER NOT NULL DEFAULT 100
  CHECK (description_scale_percent BETWEEN 70 AND 130);

-- The uploaded original of each logo, kept so it can be cropped again, and the crop applied to it
-- as JSON {"left":n,"top":n,"right":n,"bottom":n,"zoom":n} (percent trims). logo_data /
-- logo_mr_data hold the cropped image that documents print. NULL: no crop.
ALTER TABLE companies ADD COLUMN logo_source_media_type TEXT;
ALTER TABLE companies ADD COLUMN logo_source_data TEXT;
ALTER TABLE companies ADD COLUMN logo_crop TEXT CHECK (logo_crop IS NULL OR json_valid(logo_crop));
ALTER TABLE companies ADD COLUMN logo_mr_source_media_type TEXT;
ALTER TABLE companies ADD COLUMN logo_mr_source_data TEXT;
ALTER TABLE companies ADD COLUMN logo_mr_crop TEXT CHECK (logo_mr_crop IS NULL OR json_valid(logo_mr_crop));
