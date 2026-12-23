<?php
/* Plugin Name: Writer fault injection (test site only)
 * A post title or upload name carrying "fault-<mode>-<token>" fails once:
 * after = stored, reply lost (502); before = nothing stored (502); slow = stored, no reply for 70 s. */
function writer_fault($request, $when) {
    if ($request->get_method() !== 'POST') return;
    $title = $request->get_param('title');
    if (is_array($title)) $title = $title['raw'] ?? '';
    $text = $title . ' ' . $request->get_header('content_disposition');
    if (!preg_match('/fault-(after|before|slow)-([a-z0-9]+)/', $text, $m)) return;
    if (($m[1] === 'before') !== ($when === 'before')) return;
    if (!preg_match('#^/wp/v2/(posts|media)#', $request->get_route())) return;
    if (!add_option('writer_fault_' . $m[1] . $m[2], 1, '', false)) return;
    if ($m[1] === 'slow') { ignore_user_abort(true); sleep(70); exit; }
    status_header(502); header('Content-Type: text/html'); echo '<h1>502 Bad Gateway</h1>'; exit;
}
add_filter('rest_pre_dispatch', function ($r, $s, $q) { writer_fault($q, 'before'); return $r; }, 10, 3);
add_filter('rest_post_dispatch', function ($r, $s, $q) { if (!$r->is_error()) writer_fault($q, 'after'); return $r; }, 10, 3);
