-- The Android app now honours min_supported_app_version with an "update the app" screen. The value
-- seeded in 0003 (1.0.0) is above the first release (0.1.0), so it would lock everyone out. A value
-- an admin has already changed is kept.
update ref.app_config
   set value = '"0.1.0"'::jsonb,
       description = 'Android apps below this show the update screen and cannot be used'
 where key = 'min_supported_app_version'
   and value = '"1.0.0"'::jsonb;
