# Nebula Organiser

A Home Assistant add-on that organises your IPTV once, on Home Assistant, and sends the result to every [Nebula TV](https://github.com/ibirchley/Nebula-TV). The TVs get a tidy Sky-style channel list, a small ready-made TV guide, clean logos, films and series prepared in advance, live scores, shared history and nightly backups, so the TV box has far less to do.

It's made for a house where Home Assistant is always on and the TVs may be on a VPN (such as Surfshark), which stops them reaching the home network. Home Assistant sends everything **to** the TVs instead, so that doesn't matter.

---

## Install

1. In Home Assistant: **Settings → Add-ons → Add-on store → ⋮ → Repositories**, add `https://github.com/ibirchley/Nebula-TV`.
2. Install **Nebula Organiser**, start it and turn on **Show in sidebar**.
3. Open it from the sidebar. The **setup wizard** asks for your Xtream Codes login, your region, which countries to include and any extra provider groups, then shows a 6-digit code for the TV.
4. Update an add-on any time with **⋮ → Check for updates → Update**.

## Getting the list onto a TV

- **Send to TVs (recommended, works with a VPN on the TV):** under **Setup → Send to TVs**, add the TV's address and Nebula's control key. Home Assistant sends the list, guide, logos, films and everything else to Nebula, and sends it again whenever something changes.
- **Pair with a code (TVs without a VPN):** in Nebula, **Settings → Playlists → Add playlist → Nebula Organiser**, type Home Assistant's address and the 6-digit code.
- **Away from home:** install the Tailscale add-on and use the Tailscale address.

---

## The channel list

**My list** (phone-first): each group is a section you can fold. Drag ⠿ to reorder (numbers follow the order in a group), drag onto another group to move a channel (it keeps its number), drag a group to change the order on the TV. Tap a number or name to change it; if a number is taken you can swap the two. Most changes have **Undo**.

**Numbers**
- **Sky channels** use Sky's numbers for your region (101–999), including the right BBC One and ITV.
- **USA** uses **DirecTV's numbers + 1000** (CNN 1202, ESPN 1206, Fox News 1360), grouped as News, Sports, Entertainment, Kids and so on. Ones DirecTV doesn't have can go in the 1900s.
- **Ireland, Canada, Australia, New Zealand** start at 2001, 2101, 2201 and 2301; other countries get the next free block from 2401.
- Nothing ever clashes with Sky's numbers, and every suggested number is a free one.

**Add**: search everything at your provider, or **Add all** of one of its groups with numbers picked for you.
**Groups**: make your own, rename any, reorder them. Sky's categories (Entertainment, Movies, Sports, News, Kids…) always come first in Sky's order, even if renamed; every other group (your own, USA, other countries, added provider groups) follows them, in your order.
**Versions**: each channel keeps up to four spare versions, sent to the TV for Nebula's **Versions** button and automatic fall-back.

## TV guide

- Your provider's guide, with channels matched automatically.
- Missing listings filled from **free guides** (epgshare01 per country, EPGTalk for US local stations) and any XMLTV links you add.
- Trimmed to your channels and the days you choose (7 by default), so the TV loads a small file.
- **Tidy up** suggests guide matches for channels that have none.

## Logos

Better logos from **tv-logos** and **iptv-org**, downloaded once, shrunk to TV size and sent to the TVs. Tap ⋯ on a channel to pick another.

## Films and series

- **Films** tab: choose which provider categories show, rename them, set their order; *English-speaking only*, *Hide adult* and *Tidy names* in one tap.
- **Ready-made for the TVs**: a slim catalogue of just those categories, **posters** for the top titles (3,000 by default), the **streaming-service sorting** (Netflix, Prime Video, Disney+… from Wikipedia's lists of originals) and **details** (plot, cast, episodes), fetched slowly at about 3 am. Nebula reads them from the TV itself, so Films and Box sets open quickly.
- Nebula loads the titles from your provider with these choices; that login's live channels are hidden because the organised list has them.

## Two logins

Add a second username and password on the same server. Each TV then has two connections: watch on one while recording or showing a second picture on the other. Choose which login each TV uses first under **Send to TVs**.

## Keeping channels working

- **Channel check:** every night at about 4 am each channel is tried, one at a time and never while someone's watching. A channel that doesn't play is swapped for a version that does, and broken versions are tried again every 45 minutes (best picture first) and switched back as soon as they work. Optionally leave out channels with no working version.
- **Buffering watchdog:** the TVs report every stall. A channel that keeps buffering is moved to a steadier version for six hours; if several channels buffer at once it's the connection (VPN or broadband), so nothing is moved and you get an alert.

## Live sport

Live scores for Nebula's **Sports centre** are fetched here, once a minute while a TV is on the Sports page and every 20 minutes otherwise, instead of by each TV.

## Sharing, backups and control

- **Shared watching:** favourites, Continue watching, resume points, Watch later and reminders are passed between the TVs every couple of minutes (newest wins).
- **Backups:** every TV is backed up each night at about 2 am; two weeks are kept. **Restore** puts a TV back as it was on that day.
- **Voice and Echo Hub:** *Setup → Home Assistant → Voice and Echo Hub* writes a `nebula_voice.yaml` package and a secret line. After a restart you get scripts like *Living room BBC One*, *Living room pause* and *Living room off* for Alexa (“Alexa, turn on Living room BBC One”), routines and the Echo Hub.

## Phone remote

The **Remote** tab is Nebula's own phone remote (buttons, typing, search and the rest), working through Home Assistant: at home, or anywhere through the Home Assistant app and Nabu Casa, without the krausenbench.co.uk relay. The buttons go from Home Assistant straight to the TV on your home network, so it works with a VPN on the TV. Needs Nebula build 305 or later. (Listening on the phone's headphones still needs the phone on home Wi-Fi.) The organiser reopens on the Remote tab if that's where you were, so a home-screen shortcut to it (Home Assistant app → Settings → Companion app → Manage shortcuts) opens straight to the remote.

## Home Assistant sensors and alerts

| Entity | Shows |
|---|---|
| `sensor.nebula_organiser_channels` | Channels in the list; working, swapped and broken; last check and refresh |
| `sensor.nebula_provider_expiry` | When the subscription ends, with days left |
| `sensor.nebula_connections` | Connections in use, per login |
| `sensor.nebula_tvs` | Each TV: off, on, or watching |
| `sensor.nebula_<tv>_now_playing` | Channel or title, programme, when it ends, paused |
| `sensor.nebula_stream_health` | Good / some buffering / struggling, worst channels, what was moved |
| `binary_sensor.nebula_organiser_problem` | On when something needs attention, with the reasons |
| `binary_sensor.nebula_organiser_vpn` | Whether the organiser's VPN is connected |

**Alerts** (at most once a day each), sent with the service you choose (`script.notify_family` by default) and as the event `nebula_organiser_alert`: subscription ending within a week, the list not updating, broken channels after the nightly check, and the connection struggling.

## VPN for the organiser

**Setup → VPN for the organiser**: choose (or paste) a WireGuard file from Surfshark (surfshark.com → VPN → Manual setup → Router → WireGuard). Everything the organiser sends to your provider then goes through the VPN; the home network, Home Assistant, Tailscale and the TVs are reached directly, and the rest of Home Assistant (Ring, Tado, Alexa) isn't affected. The internet is only reachable through the VPN, so if it drops nothing goes out without it (kill switch).

The add-on needs network admin rights for this, so Home Assistant shows a lower security rating for it.

---

## Privacy and security

- Your provider login, the WireGuard file and the TVs' control keys stay inside the add-on and are never shown back in the editor.
- The editor only opens through Home Assistant. TV links and the control address need the add-on's **private key**; if one is ever shared, **Setup → Make a new private key**.
- Without the VPN, the organiser talks to your provider from your normal broadband (list, guide, films, and the channel check, which plays channels briefly). Turn the channel check off, or use the VPN, if you don't want that.

## Which Nebula build

Most features need a recent Nebula TV: sending to TVs (build 295+), films and series choices (296+), Versions button with spares (298+), two logins (299+), streaming-service sorting (300+), ready-made films (301+), sharing and live scores (302+), backups and now playing (303+), buffering watchdog (304+), phone remote through Home Assistant (305+).
