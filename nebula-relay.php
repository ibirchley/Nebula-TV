<?php
/*
 * Nebula TV relay
 * Alexa, a shortcut on your phone, or anything else that can open a web address leaves a command here.
 * Nebula on your TVs checks every couple of seconds and carries it out.
 *
 * Put this file next to Nebula's web version, for example https://krausenbench.co.uk/tv/nebula-relay.php
 * It needs PHP 7 or later and keeps its data in a private folder beside it (nebula-relay-data).
 *
 * Leave a command:   nebula-relay.php?k=YOUR_KEY&do=channel&v=BBC%20One      (optional &tv=Lounge for one TV)
 * Nebula collects:   nebula-relay.php?k=YOUR_KEY&poll=1&after=ID&tv=Lounge
 * Alexa skill:       set the skill's HTTPS endpoint to nebula-relay.php?k=YOUR_KEY&skill=YOUR_SKILL_ID
 *                    ("Alexa, ask the telly to put BBC One on": one skill covers every channel)
 *                    Rooms: "Alexa, ask the telly, this is the lounge" ties that Echo to the Lounge TV;
 *                    "...put CBeebies on upstairs" sends one command to another room's TV.
 */
header('Cache-Control: no-store, max-age=0');
header('Access-Control-Allow-Origin: *');
header('X-Robots-Tag: noindex');

function reply($code, $data) { http_response_code($code); header('Content-Type: application/json; charset=utf-8'); echo json_encode($data); exit; }
function clean_tv($s) { return substr(preg_replace('/[^a-z0-9]+/', '', strtolower((string)$s)), 0, 40); }

$k = isset($_GET['k']) ? (string)$_GET['k'] : (isset($_REQUEST['k']) ? (string)$_REQUEST['k'] : '');
if (!preg_match('/^[A-Za-z0-9_-]{12,64}$/', $k)) reply(403, ['ok' => false, 'error' => 'Missing or wrong key']);

$dir = __DIR__ . '/nebula-relay-data';
if (!is_dir($dir)) {
    if (!@mkdir($dir, 0700, true)) reply(500, ['ok' => false, 'error' => 'The web server would not let the relay make its data folder. Create a folder called nebula-relay-data next to this file and let the web server write to it']);
}
if (!file_exists($dir . '/.htaccess')) @file_put_contents($dir . '/.htaccess', "Require all denied\nDeny from all\n");
if (!file_exists($dir . '/index.html')) @file_put_contents($dir . '/index.html', '');

/* ---- the command list for this key, kept in one small file and locked while it changes ---- */
$file = $dir . '/' . hash('sha256', 'nebula-relay|' . $k) . '.json';
$fp = @fopen($file, 'c+');
if (!$fp) reply(500, ['ok' => false, 'error' => 'The relay could not save to its data folder']);
flock($fp, LOCK_EX);
$raw = stream_get_contents($fp);
$q = json_decode($raw ? $raw : '', true);
if (!is_array($q)) $q = ['n' => 0, 'list' => [], 'seen' => []];
if (!isset($q['seen']) || !is_array($q['seen'])) $q['seen'] = [];
if (!isset($q['names']) || !is_array($q['names'])) $q['names'] = [];   // room as the TV spells it, for Alexa to say
if (!isset($q['echo']) || !is_array($q['echo'])) $q['echo'] = [];     // which Echo controls which room's TV
$now = microtime(true);
// commands are kept for two minutes, so a TV that's busy for a moment still gets them, but an old one never fires later
$q['list'] = array_values(array_filter($q['list'], function ($c) use ($now) { return $now - $c['t'] < 120; }));
foreach ($q['seen'] as $name => $t) if ($now - $t > 30 * 86400) unset($q['seen'][$name], $q['names'][$name]);

/* an Echo Show card: channel, programme, time left with a bar, and what's next */
function apl_card($d) {
    $doc = ['type' => 'APL', 'version' => '2023.2', 'theme' => 'dark',
        'mainTemplate' => ['parameters' => ['payload'], 'items' => [[
            'type' => 'Frame', 'width' => '100vw', 'height' => '100vh', 'backgroundColor' => '#0d1220',
            'items' => [[
                'type' => 'Container', 'width' => '100vw', 'height' => '100vh', 'paddingLeft' => '7vw', 'paddingRight' => '7vw', 'justifyContent' => 'center',
                'items' => [
                    ['type' => 'Container', 'direction' => 'row', 'alignItems' => 'center', 'items' => [
                        ['type' => 'Image', 'source' => '${payload.d.logo}', 'width' => '12vh', 'height' => '12vh', 'scale' => 'best-fit', 'display' => "\${payload.d.logo ? 'normal' : 'none'}", 'paddingRight' => '2vw'],
                        ['type' => 'Text', 'text' => '${payload.d.head}', 'fontSize' => '3.6vh', 'color' => '#8fa3bf'],
                        ['type' => 'Text', 'text' => '${payload.d.channel}', 'fontSize' => '3.6vh', 'fontWeight' => '700', 'color' => '#c9d6e6', 'paddingLeft' => '1.5vw'],
                    ]],
                    ['type' => 'Text', 'text' => '${payload.d.title}', 'fontSize' => '8vh', 'fontWeight' => '700', 'color' => '#ffffff', 'maxLines' => 2, 'paddingTop' => '2.5vh'],
                    ['type' => 'Text', 'text' => '${payload.d.when}', 'fontSize' => '3.8vh', 'color' => '#c9d6e6', 'paddingTop' => '1vh'],
                    ['type' => 'Container', 'paddingTop' => '3vh', 'display' => "\${payload.d.progress >= 0 ? 'normal' : 'none'}", 'items' => [
                        ['type' => 'Frame', 'width' => '86vw', 'height' => '1.2vh', 'borderRadius' => '1vh', 'backgroundColor' => '#26324a', 'items' => [
                            ['type' => 'Frame', 'width' => '${payload.d.progress * 86}vw', 'height' => '1.2vh', 'borderRadius' => '1vh', 'backgroundColor' => '#8b6cff'],
                        ]],
                    ]],
                    ['type' => 'Text', 'text' => '${payload.d.next}', 'fontSize' => '3.6vh', 'color' => '#8fa3bf', 'paddingTop' => '3vh'],
                ],
            ]],
        ]]]];
    foreach (['head', 'channel', 'logo', 'title', 'when', 'next'] as $f) if (!isset($d[$f])) $d[$f] = '';
    if (!isset($d['progress'])) $d['progress'] = -1;
    if (!preg_match('#^https://#', $d['logo'])) $d['logo'] = '';   // Echo Shows only load secure pictures
    return ['type' => 'Alexa.Presentation.APL.RenderDocument', 'token' => 'nebula', 'document' => $doc, 'datasources' => ['d' => $d]];
}
function save_and_close($fp, $q) { ftruncate($fp, 0); rewind($fp); fwrite($fp, json_encode($q)); fflush($fp); flock($fp, LOCK_UN); fclose($fp); }
function add_cmd(&$q, $do, $v, $tv, $now) {
    $q['n'] = (int)$q['n'] + 1;
    $q['list'][] = ['id' => $q['n'], 't' => $now, 'do' => $do, 'v' => substr(trim((string)$v), 0, 120), 'tv' => clean_tv($tv)];
    if (count($q['list']) > 30) $q['list'] = array_slice($q['list'], -30);
}
function listening($q, $now) { $l = []; foreach ($q['seen'] as $name => $t) if ($now - $t < 15) $l[] = $name; return $l; }
function room_say($q, $r) { return isset($q['names'][$r]) ? $q['names'][$r] : $r; }
/* "cbeebies on upstairs", "bbc one in the lounge": a known room at the end of what was said, split off */
function split_room($q, $phrase) {
    $w = preg_split('/\s+/', trim(strtolower($phrase)));
    for ($n = min(3, count($w) - 1); $n >= 1; $n--) {
        $r = clean_tv(implode(' ', array_slice($w, -$n)));
        if ($r === '' || $r === 'tv' || !isset($q['seen'][$r])) continue;
        $rest = implode(' ', array_slice($w, 0, count($w) - $n));
        $rest = preg_replace('/\s+(in|on|for|to)(\s+the)?$/', '', $rest);
        $rest = preg_replace('/\s+the$/', '', $rest);
        if (trim($rest) !== '') return [trim($rest), $r];
    }
    return [$phrase, ''];
}

@date_default_timezone_set('Europe/London');

/* ---- the guide each TV shares: what's on now and next on your channels, and what that TV is playing ---- */
$epgBase = $dir . '/' . hash('sha256', 'nebula-relay|' . $k) . '-epg-';
function epg_all($epgBase) {   // room => snapshot, newest first
    $out = [];
    foreach ((array)glob($epgBase . '*.json') as $f) {
        $j = json_decode((string)@file_get_contents($f), true);
        if (is_array($j) && isset($j['t'])) $out[substr(basename($f, '.json'), strlen(basename($epgBase)))] = $j;
    }
    uasort($out, function ($a, $b) { return $b['t'] - $a['t']; });
    return $out;
}
/* spoken names to channel names: "bbc one" = BBC One HD, "itv two" = ITV2, "channel four" = Channel 4 */
function ch_norm($x) {
    $w = ['zero' => 0, 'one' => 1, 'two' => 2, 'three' => 3, 'four' => 4, 'five' => 5, 'six' => 6, 'seven' => 7, 'eight' => 8, 'nine' => 9, 'ten' => 10, 'eleven' => 11, 'twelve' => 12];
    $x = strtolower(str_replace('.', '', (string)$x));
    $x = str_replace(['&', '+'], [' and ', ' plus '], $x);
    $x = preg_replace('/\b(hd|fhd|uhd|4k|sd|uk|gb|eng|en)\b/', ' ', $x);
    $x = trim(preg_replace('/[^a-z0-9]+/', ' ', $x));
    $x = preg_replace_callback('/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/', function ($m) use ($w) { return (string)$w[$m[1]]; }, $x);
    return preg_replace('/^the /', '', $x);
}
function ch_find($snaps, $spoken, $prefer) {
    $q = ch_norm($spoken); $qt = str_replace(' ', '', $q);
    if ($qt === '') return null;
    $lists = [];
    if ($prefer !== '' && isset($snaps[$prefer])) $lists[] = $snaps[$prefer];
    foreach ($snaps as $r => $sn) if ($r !== $prefer) $lists[] = $sn;
    $tests = [
        function ($n) use ($qt) { return str_replace(' ', '', $n) === $qt; },
        function ($n) use ($qt) { $t = str_replace(' ', '', $n); return strpos($t, $qt) === 0 && !preg_match('/^\d/', (string)substr($t, strlen($qt), 1)); },
        function ($n) use ($q) { return strpos(' ' . $n . ' ', ' ' . $q . ' ') !== false; },
        function ($n) use ($qt) { return strpos(str_replace(' ', '', $n), $qt) !== false; },
    ];
    foreach ($tests as $test) foreach ($lists as $sn) {
        $best = null;
        foreach ((array)pick($sn, ['ch'], []) as $c) if ($test(ch_norm(pick($c, ['n'])))) { if (!$best || ((int)pick($c, ['num'], 0) ?: 99999) < ((int)pick($best, ['num'], 0) ?: 99999)) $best = $c; }
        if ($best) return $best;
    }
    return null;
}
function say_time($ms) { return str_replace([':00', ' '], ['', ' '], date('g:i a', (int)($ms / 1000))); }
function mins_word($m) { $m = max(0, (int)round($m)); if ($m >= 90) { $h = floor($m / 60); $r = $m % 60; return $h . ' hour' . ($h > 1 ? 's' : '') . ($r ? ' and ' . $r . ' minutes' : ''); } return $m . ' minute' . ($m === 1 ? '' : 's'); }
/* now and next for one channel, worked out from the shared times so a slightly old snapshot is still right */
function ch_now_next($c, $nowMs) {
    $now = pick($c, ['now'], null); $next = pick($c, ['next'], null);
    if ($now && (int)pick($now, ['e'], 0) <= $nowMs && $next && (int)pick($next, ['s'], 0) <= $nowMs) { $now = $next; $next = null; }
    if ($now && (int)pick($now, ['e'], 0) <= $nowMs) $now = null;
    return [$now, $next];
}

/* ---- Alexa custom skill: Alexa posts what you said, the relay queues it and answers out loud ---- */
function pick($a, $path, $d = '') { foreach ($path as $k) { if (!is_array($a) || !array_key_exists($k, $a)) return $d; $a = $a[$k]; } return $a; }   // works on old PHP too
$body = (isset($_SERVER['REQUEST_METHOD']) && $_SERVER['REQUEST_METHOD'] === 'POST') ? file_get_contents('php://input') : '';
$alexa = $body ? json_decode($body, true) : null;
if (isset($_GET['publish'])) {   // a TV sharing its guide snapshot
    flock($fp, LOCK_UN); fclose($fp);
    if (!is_array($alexa) || strlen($body) > 600000) reply(400, ['ok' => false, 'error' => 'Bad guide snapshot']);
    $room = clean_tv(isset($_GET['tv']) ? $_GET['tv'] : ''); if ($room === '') $room = 'tv';
    $alexa['t'] = round(microtime(true) * 1000);
    @file_put_contents($epgBase . $room . '.json', json_encode($alexa), LOCK_EX);
    reply(200, ['ok' => true]);
}
/* ---- nightly copies of each TV's setup, so a reset or new TV gets everything back from the relay key alone ---- */
$bkBase = $dir . '/' . hash('sha256', 'nebula-relay|' . $k) . '-backup-';
if (isset($_GET['backup']) && $body !== '') {   // a TV saving its setup
    flock($fp, LOCK_UN); fclose($fp);
    if (strlen($body) > 20000000) reply(413, ['ok' => false, 'error' => 'The setup is too big to keep']);
    $j = json_decode($body, true);
    if (!is_array($j) || !isset($j['nebula'])) reply(400, ['ok' => false, 'error' => 'That is not a Nebula setup']);
    $room = clean_tv(isset($_GET['tv']) ? $_GET['tv'] : ''); if ($room === '') $room = 'tv';
    $f = $bkBase . $room . '.json';
    if (file_exists($f)) @copy($f, $bkBase . $room . '.prev');   // keep the one before too
    $meta = ['room' => isset($_GET['tv']) ? substr((string)$_GET['tv'], 0, 40) : $room, 't' => round(microtime(true) * 1000), 'size' => strlen($body)];
    if (@file_put_contents($f, $body, LOCK_EX) === false) reply(500, ['ok' => false, 'error' => 'The relay could not save the setup']);
    @file_put_contents($bkBase . $room . '.meta', json_encode($meta), LOCK_EX);
    reply(200, ['ok' => true, 'saved' => $meta]);
}
if (isset($_GET['backups'])) {   // which TVs have a copy, and when
    flock($fp, LOCK_UN); fclose($fp);
    $list = [];
    foreach ((array)glob($bkBase . '*.json') as $f) {
        $room = substr(basename($f, '.json'), strlen(basename($bkBase)));
        $m = json_decode((string)@file_get_contents($bkBase . $room . '.meta'), true);
        if (!is_array($m)) $m = ['room' => $room, 't' => filemtime($f) * 1000, 'size' => filesize($f)];
        $m['id'] = $room;
        $list[] = $m;
    }
    usort($list, function ($a, $b) { return $b['t'] - $a['t'] > 0 ? 1 : -1; });
    reply(200, ['ok' => true, 'list' => $list]);
}
if (isset($_GET['restore'])) {   // hand a saved setup back
    flock($fp, LOCK_UN); fclose($fp);
    $room = clean_tv($_GET['restore']); if ($room === '') $room = 'tv';
    $f = $bkBase . $room . (isset($_GET['prev']) ? '.prev' : '.json');
    if (!file_exists($f)) reply(404, ['ok' => false, 'error' => 'No saved setup for that TV']);
    header('Content-Type: application/json; charset=utf-8'); readfile($f); exit;
}
if (is_array($alexa) && isset($alexa['request']['type'])) {
    $screen = is_array(pick($alexa, ['context', 'System', 'device', 'supportedInterfaces', 'Alexa.Presentation.APL'], null));
    $card = null;   // set before $say to show a programme on an Echo Show
    $say = function ($text, $end = true) use ($fp, &$q, &$card, $screen) {
        save_and_close($fp, $q);
        header('Content-Type: application/json; charset=utf-8');
        $resp = ['outputSpeech' => ['type' => 'PlainText', 'text' => $text], 'shouldEndSession' => $end];
        if ($screen && $card) $resp['directives'] = [apl_card($card)];
        echo json_encode(['version' => '1.0', 'response' => $resp]);
        exit;
    };
    // only your own skill may use this key, and only with a fresh request
    $app = pick($alexa, ['session', 'application', 'applicationId'], pick($alexa, ['context', 'System', 'application', 'applicationId']));
    $want = isset($_GET['skill']) ? (string)$_GET['skill'] : '';
    if ($want === '' || $app !== $want) { flock($fp, LOCK_UN); fclose($fp); reply(403, ['ok' => false, 'error' => 'Add &skill= with your skill ID to the endpoint address']); }
    $ts = strtotime((string)pick($alexa, ['request', 'timestamp']));
    if (!$ts || abs(time() - $ts) > 150) { flock($fp, LOCK_UN); fclose($fp); reply(400, ['ok' => false, 'error' => 'Old request']); }

    $type = $alexa['request']['type'];
    $dev = (string)pick($alexa, ['context', 'System', 'device', 'deviceId']);
    $devKey = $dev === '' ? '' : substr(hash('sha256', 'echo|' . $dev), 0, 24);
    // which TV: a room said out loud, else the endpoint's &tv=, else the room this Echo is tied to, else every TV
    $tv = clean_tv(isset($_GET['tv']) ? $_GET['tv'] : '');
    if ($tv === '' && $devKey !== '' && isset($q['echo'][$devKey])) $tv = $q['echo'][$devKey];
    $nobodyFor = function ($room) use ($q, $now) {
        $l = listening($q, $now);
        if ($room === '') return count($l) ? '' : ' But Nebula isn\'t open on any TV right now. Open it, then ask me again.';
        return in_array($room, $l) ? '' : ' But Nebula isn\'t open on the ' . room_say($q, $room) . ' TV right now. Open it, then ask me again.';
    };
    $where = function ($room) use ($q) { if ($room === '') return ''; $n = room_say($q, $room); return preg_match('/^(upstairs|downstairs)$/i', $n) ? ' ' . strtolower($n) : ' in the ' . $n; };
    $snaps = epg_all($epgBase);
    $nowMs = round(microtime(true) * 1000);
    /* the programme card for an Echo Show, from one channel's now and next */
    $cardFor = function ($c, $head) use ($nowMs) {
        list($now, $next) = ch_now_next($c, $nowMs);
        $s = (int)pick($now, ['s'], 0); $e = (int)pick($now, ['e'], 0);
        return ['head' => $head, 'channel' => (string)pick($c, ['n']), 'logo' => (string)pick($c, ['logo']),
            'title' => $now ? (string)pick($now, ['t']) : 'No guide for this channel right now',
            'when' => $now ? say_time($s) . ' to ' . say_time($e) . ', ' . mins_word(($e - $nowMs) / 60000) . ' left' : '',
            'progress' => $now && $e > $s ? max(0, min(1, ($nowMs - $s) / ($e - $s))) : -1,
            'next' => $next ? 'Next at ' . say_time((int)pick($next, ['s'], 0)) . ': ' . pick($next, ['t']) : ''];
    };
    /* what a TV is playing: the Echo's own room first, else whichever TV played most recently */
    $playingIn = function () use ($snaps, &$tv, $nowMs) {
        if ($tv !== '' && isset($snaps[$tv]) && pick($snaps[$tv], ['playing'], null) && $nowMs - $snaps[$tv]['t'] < 4 * 3600000) return [$tv, $snaps[$tv]];
        foreach ($snaps as $r => $sn) if (pick($sn, ['playing'], null) && $nowMs - $sn['t'] < 4 * 3600000) return [$r, $sn];
        return [null, null];
    };
    if ($type === 'LaunchRequest') $say('Nebula is listening. Say a channel, like BBC One, or pause, or stop.', false);
    if ($type !== 'IntentRequest') $say('', true);

    $intent = (string)pick($alexa, ['request', 'intent', 'name']);
    $slot = function ($n) use ($alexa) {   // the canonical value when Alexa matched a synonym ("films" -> movies), else what was said
        $sl = pick($alexa, ['request', 'intent', 'slots', $n], []);
        $r = pick($sl, ['resolutions', 'resolutionsPerAuthority', 0], null);
        if ($r && pick($r, ['status', 'code']) === 'ER_SUCCESS_MATCH') return (string)pick($r, ['values', 0, 'value', 'name']);
        return trim((string)pick($sl, ['value']));
    };
    switch ($intent) {
        case 'ChannelIntent':
            list($c, $room) = split_room($q, $slot('channel'));
            if ($room !== '') $tv = $room;
            $c = preg_replace('/^((put|stick|bung|switch|turn|change|flick|tune|go|over|to|on|watch|play)\s+)+/i', '', $c);
            $c = preg_replace('/(\s+(on|please|for me))+$/i', '', $c);
            if ($c === '') $say('Which channel?', false);
            // v312: "put cats on YouTube" / "play YouTube cats": the top result plays in Nebula YouTube
            if (preg_match('/^(.+?)\s+(on|from)\s+you\s?tube$/i', $c, $ym) || preg_match('/^you\s?tube\s+(.+)$/i', $c, $ym)) {
                $what = trim($ym[1]);
                add_cmd($q, 'youtube', $what, $tv, $now);
                $say('Playing ' . $what . ' on YouTube' . $where($tv) . '.' . $nobodyFor($tv));
            }
            add_cmd($q, 'channel', $c, $tv, $now);
            $found = ch_find($snaps, $c, $tv); if ($found) $card = $cardFor($found, 'Putting it on');
            $say('Putting ' . $c . ' on' . $where($tv) . '.' . $nobodyFor($tv));
        // v312: needs a YouTubeIntent in the skill, with a {query} slot of type AMAZON.SearchQuery ("play {query} on youtube")
        case 'YouTubeIntent': {
            list($what, $room) = split_room($q, $slot('query'));
            if ($room !== '') $tv = $room;
            $what = trim(preg_replace('/(\s+(on|from)\s+you\s?tube)$/i', '', $what));
            if ($what === '') $say('What should I find on YouTube?', false);
            add_cmd($q, 'youtube', $what, $tv, $now);
            $say('Playing ' . $what . ' on YouTube' . $where($tv) . '.' . $nobodyFor($tv));
        }
        case 'PauseIntent': add_cmd($q, 'pause', '', $tv, $now); $say('OK.' . $nobodyFor($tv));
        case 'StopTvIntent': add_cmd($q, 'stop', '', $tv, $now); $say('Stopping' . $where($tv) . '.' . $nobodyFor($tv));
        case 'NextIntent': add_cmd($q, 'up', '', $tv, $now); $say('Next channel.' . $nobodyFor($tv));
        case 'PreviousIntent': add_cmd($q, 'last', '', $tv, $now); $say('Back to the last channel.' . $nobodyFor($tv));
        case 'LightsIntent': $l = strtolower($slot('level')); add_cmd($q, 'lights', in_array($l, ['off', 'dim', 'up', 'on']) ? $l : 'dim', $tv, $now); $say('OK.' . $nobodyFor($tv));
        case 'SleepIntent': $m = (int)$slot('minutes'); if ($m < 1) $m = 60; add_cmd($q, 'sleep', (string)$m, $tv, $now); $say('The telly' . $where($tv) . ' will turn off in ' . $m . ' minutes.' . $nobodyFor($tv));
        case 'VolumeUpIntent': case 'VolumeDownIntent':
            $n = (int)$slot('amount'); if ($n < 1) $n = 3; if ($n > 15) $n = 15;
            add_cmd($q, 'volume', ($intent === 'VolumeUpIntent' ? 'up ' : 'down ') . $n, $tv, $now); $say('OK.' . $nobodyFor($tv));
        case 'MuteIntent': add_cmd($q, 'volume', 'mute', $tv, $now); $say('OK.' . $nobodyFor($tv));
        case 'TvOffIntent': add_cmd($q, 'power', 'off', $tv, $now); $say('Turning off' . $where($tv) . '. Goodnight.' . $nobodyFor($tv));
        case 'SleepCancelIntent': add_cmd($q, 'sleep', 'off', $tv, $now); $say('Sleep timer cancelled.' . $nobodyFor($tv));
        case 'PageIntent': add_cmd($q, 'page', strtolower($slot('page')), $tv, $now); $say('OK.' . $nobodyFor($tv));
        case 'SetRoomIntent':
            if ($devKey === '') $say('Sorry, I can\'t tell which Echo this is.');
            $raw = preg_replace('/^(the|my|our)\s+/i', '', trim($slot('room')));
            $r = clean_tv($raw);
            if ($r === '') $say('Which room is this? Say, for example, this is the lounge.', false);
            $q['echo'][$devKey] = $r;
            $known = isset($q['seen'][$r]) ? '' : ' I haven\'t heard from a TV called ' . $raw . ' yet, so set that TV\'s room to ' . $raw . ' in Nebula\'s settings.';
            $say('OK. This Echo now controls the ' . room_say($q, $r) . ' TV.' . $known);
        case 'EveryRoomIntent':
            if ($devKey !== '') unset($q['echo'][$devKey]);
            $say('OK. This Echo now controls every TV.');
        case 'WhichRoomIntent':
            $say($devKey !== '' && isset($q['echo'][$devKey]) ? 'This Echo controls the ' . room_say($q, $q['echo'][$devKey]) . ' TV.' : 'This Echo controls every TV. To tie it to one, say: this is the lounge.');
        case 'WhatsOnIntent': {
            $raw = $slot('channel');
            $nextOnly = (bool)preg_match('/^(next|after this|later)\s+(on\s+)?/i', $raw);
            $raw = preg_replace('/^((next|after this|later|now|right now)\s+)?(on\s+)?/i', '', $raw);
            $raw = preg_replace('/\s+(now|right now|tonight|next)$/i', '', $raw);
            if (!count($snaps)) $say('I don\'t have your guide yet. Open Nebula on the telly for a minute, then ask me again.');
            $c = ch_find($snaps, $raw, $tv);
            if (!$c) $say('I couldn\'t find ' . $raw . ' in your guide.');
            list($n0, $nx) = ch_now_next($c, $nowMs);
            $name = (string)pick($c, ['n']);
            $card = $cardFor($c, 'On ' . $name);
            if ($nextOnly) $say($nx ? 'Next on ' . $name . ', at ' . say_time((int)pick($nx, ['s'], 0)) . ': ' . pick($nx, ['t']) . '.' : 'I don\'t know what\'s next on ' . $name . '.');
            if (!$n0) $say($nx ? 'Nothing listed on ' . $name . ' right now. Next, at ' . say_time((int)pick($nx, ['s'], 0)) . ': ' . pick($nx, ['t']) . '.' : 'There\'s nothing in the guide for ' . $name . ' right now.');
            $say('On ' . $name . ' now: ' . pick($n0, ['t']) . ', until ' . say_time((int)pick($n0, ['e'], 0)) . '.' . ($nx ? ' Then ' . pick($nx, ['t']) . '.' : ''));
        }
        case 'WhatAmIWatchingIntent': case 'WhatsNextIntent': {
            list($room, $sn) = $playingIn();
            if (!$sn) $say('Nothing\'s playing on the telly right now.');
            $p = $sn['playing'];
            if (pick($p, ['kind']) !== 'live') {
                $left = ((float)pick($p, ['dur'], 0) - (float)pick($p, ['pos'], 0)) / 60;
                $card = ['head' => 'Watching', 'channel' => '', 'logo' => (string)pick($p, ['logo']), 'title' => (string)pick($p, ['n']), 'when' => $left > 0 ? mins_word($left) . ' left' : '',
                    'progress' => pick($p, ['dur'], 0) > 0 ? max(0, min(1, pick($p, ['pos'], 0) / pick($p, ['dur'], 1))) : -1, 'next' => ''];
                $say('You\'re watching ' . pick($p, ['n']) . ($left > 1 ? ', with ' . mins_word($left) . ' left.' : '.'));
            }
            list($n0, $nx) = ch_now_next($p, $nowMs);
            $name = (string)pick($p, ['n']);
            $card = $cardFor($p, 'Watching');
            if ($intent === 'WhatsNextIntent') $say($nx ? 'Next on ' . $name . ', at ' . say_time((int)pick($nx, ['s'], 0)) . ': ' . pick($nx, ['t']) . '.' : 'I don\'t know what\'s next on ' . $name . '.');
            if (!$n0) $say('You\'re watching ' . $name . ', but there\'s nothing in the guide for it right now.');
            $e = (int)pick($n0, ['e'], 0);
            $say('You\'re watching ' . pick($n0, ['t']) . ' on ' . $name . '. It finishes at ' . say_time($e) . ', in ' . mins_word(($e - $nowMs) / 60000) . '.' . ($nx ? ' Next is ' . pick($nx, ['t']) . '.' : ''));
        }
        case 'AMAZON.HelpIntent': $say('Say a channel, like put BBC One on, or add a room, like put CBeebies on upstairs. Ask what\'s on BBC One, or what am I watching. You can also say pause, stop, turn it up, turn it down, mute, next channel, last channel, dim the lights, sleep in 30 minutes, or turn the telly off. To tie this Echo to one TV, say this is the lounge.', false);
        default: $say('', true);   // stop, cancel, fallback: just finish
    }
}

/* ---- plain web addresses ---- */
if (isset($_REQUEST['rooms'])) {   // the TVs that have checked in this month, for the Alexa TV skill's device list
    $rooms = [];
    foreach ($q['seen'] as $r => $t) if ($r !== 'tv') $rooms[] = ['id' => $r, 'name' => isset($q['names'][$r]) ? $q['names'][$r] : $r, 'lastSeen' => (int)$t];
    flock($fp, LOCK_UN); fclose($fp);
    reply(200, ['ok' => true, 'rooms' => $rooms]);
}
if (isset($_REQUEST['poll'])) {
    $tv = clean_tv(isset($_REQUEST['tv']) ? $_REQUEST['tv'] : '');
    $all = !isset($_REQUEST['all']) || $_REQUEST['all'] !== '0';
    $after = isset($_REQUEST['after']) ? (int)$_REQUEST['after'] : -1;
    $q['seen'][$tv === '' ? 'tv' : $tv] = $now;
    if ($tv !== '') $q['names'][$tv] = substr(trim(preg_replace('/\s+/', ' ', (string)$_REQUEST['tv'])), 0, 40);
    if ($after < 0 || $after > $q['n']) {
        $out = ['ok' => true, 'n' => $q['n'], 'list' => []];   // just started: begin from now, never replay old commands
    } else {
        $list = [];
        foreach ($q['list'] as $c) {
            if ($c['id'] <= $after) continue;
            if ($c['tv'] !== '' ? $c['tv'] !== $tv : !$all) continue;
            $list[] = ['id' => $c['id'], 'do' => $c['do'], 'v' => $c['v'], 'age' => round($now - $c['t'], 1)];
        }
        $out = ['ok' => true, 'n' => $q['n'], 'list' => $list];
    }
} else {
    $do = preg_replace('/[^a-z]/', '', strtolower(isset($_REQUEST['do']) ? (string)$_REQUEST['do'] : ''));
    if ($do === '') {
        flock($fp, LOCK_UN); fclose($fp);
        reply(200, ['ok' => true, 'listening' => listening($q, $now), 'hint' => 'Add &do= and a command, for example &do=channel&v=BBC One']);
    }
    add_cmd($q, $do, isset($_REQUEST['v']) ? $_REQUEST['v'] : '', isset($_REQUEST['tv']) ? $_REQUEST['tv'] : '', $now);
    $out = ['ok' => true, 'queued' => $q['n'], 'listening' => listening($q, $now)];
}
save_and_close($fp, $q);
header('Content-Type: application/json; charset=utf-8');
echo json_encode($out);
