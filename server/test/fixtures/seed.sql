-- Seed of the test database, loaded after schema.sql. Fixed identifiers, no random value.
-- 2 lands, 2 domains, 6 expressions, 3 media, 2 links, 4 tags on two levels, 3 tagged contents.
-- Host names end in .invalid (RFC 2606): no seeded URL can be fetched.

INSERT INTO land (id, name, description, lang, fullhtml, created_at) VALUES
    (1, 'alpha', 'First test land', 'fr', 0, '2026-01-05 09:00:00'),
    (2, 'beta', 'Second test land', 'en', 0, '2026-01-06 09:00:00');

-- Sorted by name, domain 2 comes before domain 1.
INSERT INTO domain (id, name, http_status, title, description, keywords, created_at, fetched_at) VALUES
    (1, 'site-b.example.invalid', '200', 'Site B', 'First test domain', 'first, domain', '2026-01-05 09:05:00', '2026-01-05 09:06:00'),
    (2, 'site-a.example.invalid', '200', 'Site A', 'Second test domain', 'second, domain', '2026-01-05 09:07:00', NULL);

-- With the default filters (http_status 200, relevance >= 0, depth <= 3), land 1 lists expressions 1, 2 and 3.
-- Each sort key orders them differently, ascending: id 1,2,3; title 2,3,1; relevance 3,1,2; depth 1,3,2; domain name 2,1,3.
-- Expression 4 is a 404. Expression 5 is deeper than 3 and has an empty URL. Expression 6 belongs to land 2.
INSERT INTO expression (id, land_id, url, domain_id, http_status, lang, title, description, keywords, readable, created_at, fetched_at, readable_at, relevance, depth) VALUES
    (1, 1, 'https://site-b.example.invalid/charlie', 1, '200', 'fr', 'Charlie page', 'Description of the first expression', 'first, charlie', 'The first excerpt comes before the second excerpt in this page.', '2026-01-05 10:00:00', '2026-01-05 10:01:00', '2026-01-05 10:02:00', 3, 0),
    (2, 1, 'https://site-a.example.invalid/alpha', 2, '200', 'fr', 'Alpha page', 'Description of the second expression', 'second, alpha', 'Another page with a third excerpt to tag.', '2026-01-05 10:10:00', '2026-01-05 10:11:00', '2026-01-05 10:12:00', 5, 2),
    (3, 1, 'https://site-b.example.invalid/bravo', 1, '200', 'en', 'Bravo page', 'Description of the third expression', NULL, NULL, '2026-01-05 10:20:00', '2026-01-05 10:21:00', NULL, 1, 1),
    (4, 1, 'https://site-a.example.invalid/delta', 2, '404', NULL, 'Delta page', NULL, NULL, NULL, '2026-01-05 10:30:00', '2026-01-05 10:31:00', NULL, 0, 1),
    (5, 1, '', 1, '200', 'fr', 'Echo page', NULL, NULL, NULL, '2026-01-05 10:40:00', '2026-01-05 10:41:00', NULL, 2, 4),
    (6, 2, 'https://site-a.example.invalid/foxtrot', 2, '200', 'en', 'Foxtrot page', 'Description of the sixth expression', NULL, NULL, '2026-01-06 10:00:00', '2026-01-06 10:01:00', NULL, 4, 0);

-- Expression 1 has two images, one with a comma in its URL; expression 2 has a video.
INSERT INTO media (id, expression_id, url, type, width, height) VALUES
    (1, 1, 'https://site-b.example.invalid/img/one.png', 'img', 640, 480),
    (2, 1, 'https://site-b.example.invalid/img/two,large.png', 'img', NULL, NULL),
    (3, 2, 'https://site-a.example.invalid/video/three.mp4', 'video', NULL, NULL);

-- Expression 2 is the target of one link and the source of the other.
INSERT INTO expressionlink (source_id, target_id, context) VALUES
    (1, 2, 'Link from the first expression to the second'),
    (2, 3, 'Link from the second expression to the third');

-- Land 1 has two root tags, the first with two children. Land 2 has no tag.
INSERT INTO tag (id, land_id, parent_id, name, sorting, color) VALUES
    (1, 1, NULL, 'Actors', 0, '#ff0000'),
    (2, 1, 1, 'Institutions', 0, '#00ff00'),
    (3, 1, 1, 'Citizens', 1, '#0000ff'),
    (4, 1, NULL, 'Themes', 1, '#999999');

-- Each text is the slice [from_char, to_char) of the readable text of its expression.
INSERT INTO taggedcontent (id, tag_id, expression_id, text, from_char, to_char) VALUES
    (1, 2, 1, 'first excerpt', 4, 17),
    (2, 3, 1, 'second excerpt', 35, 49),
    (3, 2, 2, 'third excerpt', 20, 33);
