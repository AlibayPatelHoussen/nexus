-- Searches that do not mind accents, case, spaces or punctuation: « pokemon » finds « Pokémon »,
-- « spiderman » finds « Spider-Man » (services use replace(nexus_fold(x), ' ', '') on both sides;
-- word_similarity on nexus_fold for close spellings). Letters of other scripts are kept as they are.
CREATE OR REPLACE FUNCTION nexus_fold(t text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $fold$
  SELECT btrim(regexp_replace(
    translate(
      replace(replace(replace(lower(replace(replace(t, 'Œ', 'oe'), 'Æ', 'ae')), 'œ', 'oe'), 'æ', 'ae'), 'ß', 'ss'),
      'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĨĩĪīĬĭĮįİĴĵĶķĹĺĻļĽľŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžƠơƯưǍǎǏǐǑǒǓǔǕǖǗǘǙǚǛǜǞǟǠǡǦǧǨǩǪǫǬǭǰǴǵǸǹǺǻȀȁȂȃȄȅȆȇȈȉȊȋȌȍȎȏȐȑȒȓȔȕȖȗȘșȚțȞȟȦȧȨȩȪȫȬȭȮȯȰȱȲȳøØđĐłŁıħĦŧŦƀ',
      'aaaaaaceeeeiiiinooooouuuuyaaaaaaceeeeiiiinooooouuuuyyaaaaaaccccccccddeeeeeeeeeegggggggghhiiiiiiiiijjkkllllllnnnnnnoooooorrrrrrssssssssttttuuuuuuuuuuuuwwyyyzzzzzzoouuaaiioouuuuuuuuuuaaaaggkkoooojggnnaaaaaaeeeeiiiioooorrrruuuusstthhaaeeooooooooyyooddllihhttb'),
    '[^[:alnum:]]+', ' ', 'g'))
$fold$;

CREATE INDEX IF NOT EXISTS idx_media_title_fold ON media_items USING gin ((replace(nexus_fold(title), ' ', '')) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_iptv_channels_name_fold ON iptv_channels USING gin ((replace(nexus_fold(name), ' ', '')) gin_trgm_ops);
