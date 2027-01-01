# Nebula TV

A Sky-style IPTV app for Android TV, NVIDIA Shield and Fire TV, built around a UK living room. Load an M3U playlist or an Xtream Codes login and Nebula turns it into a proper TV service: Sky channel numbers, a full TV guide, films and box sets arranged like a streaming app, recordings, live sport and a home screen that learns what you watch.

This repository holds:

| | |
|---|---|
| `NebulaTV-android-vNNN.zip` | The app's source. The newest zip is built by GitHub Actions into **Nebula TV build N** on the [Releases](../../releases) page (full and lite versions). |
| [`nebula_organiser/`](nebula_organiser) | **Nebula Organiser**, a Home Assistant add-on that organises the channels, guide, films and more once, on Home Assistant, and sends them to every Nebula TV. See its [README](nebula_organiser/README.md). |
| `repository.yaml` | Makes this repo a Home Assistant add-on repository. |
| `nebula-relay.php` | Optional relay for controlling a TV from outside the home (Alexa, phone). |

---

## What the app does

### Channels and numbers
- **M3U links, M3U files, pasted playlists and Xtream Codes logins.** Several playlists can be merged into one line-up.
- **Sky numbering**: BBC One 101, ITV1 103, Sky Sports Main Event 401, Sky News 501, with the right regional BBC One and ITV for your area.
- **USA channels on DirecTV numbers**, kept clear of Sky's numbers, and other countries in their own blocks.
- **English only** filter, hidden groups, renamed groups, your own channel lists and favourites.
- **Two logins as one provider**: one set of channels, and a second connection for recording or a second picture while you watch.
- **Channel repair**: a channel that stops working opens on a working version from another quality or playlist. Press **V** while watching to pick a version yourself.

### TV guide
- Full guide, mini guide and now/next banner, with programmes coloured by type.
- **Fills in missing listings** from free guides (epgshare01, and EPGTalk for US local stations).
- Catch-up and **restart** on channels that support it, and timeshift (pause live TV).
- Reminders, and a **Tonight** row picked from the guide.

### Films and box sets
- Arranged like a streaming app: rows for **Netflix, Prime Video, Disney+, Apple TV+, HBO Max, Paramount+, Sky & NOW, BBC iPlayer, ITVX** and others (from playlist categories, Wikipedia's lists of originals and, optionally, TMDB).
- Genre rows, 4K row, *Continue watching*, *Watch later*, history, and one title shown once however many versions your provider lists.
- Details pages with plot, cast and trailers that play silently behind them.
- **Stremio add-ons** can add their results to searches.

### Live sport
- A **Sports centre** with live scores and fixtures across football (Premier League, Champions League, EFL, Scottish, European leagues), NFL, NBA, NHL, MLB, F1, UFC, boxing, rugby, golf and tennis, showing **which of your channels has each game**.

### Recording and playback
- Record now or from the guide (start early and finish late), series recordings, and recordings shared between linked TVs.
- Several playback engines with automatic fall-back, steadier live TV for shaky connections, Dolby passthrough, advert skipping, and a smart stream-format switch.
- **Multi-view** (several channels on screen) and previews while you browse.

### Around the house
- **Link** two or more TVs: shared history, resume points, favourites, lists and reminders, and moving what you're watching to another room.
- **Alexa** and voice control through the control address, and **Claude** for "ask about what's on".
- **Lights**: Philips Hue, Smart Life (Tuya) and Ambilight scenes for films and sport.
- **Phone**: use your phone as a remote (at home, anywhere through the relay, or through Home Assistant with Nebula Organiser), type on it, or listen through its headphones.
- **Doorbell**: a Ring doorbell press pops the live camera up on the TV, **even over other apps** such as YouTube, in a card shaped to the portrait camera; any button closes it.
- **YouTube** through [Nebula YouTube](https://github.com/ibirchley/nebula-youtube), with YouTube channels in the guide.
- Fireplace and snow screensavers, themes, a Christmas look, parental PIN and kids' mode.
- **Backups**, to a file, your own server or Nebula Organiser, and **updates** straight from this GitHub repo.

### With Nebula Organiser (Home Assistant)
When a TV's playlist comes from Nebula Organiser, the app leaves the heavy work to Home Assistant: guides, logos, channel checks, the films catalogue, posters, details, streaming-service sorting and live scores all arrive ready-made. A TV whose VPN blocks the home network still gets everything, because Home Assistant sends it in. Playlists loaded straight into Nebula work exactly as before. See [Nebula Organiser](nebula_organiser/README.md).

---

## Installing the app

1. On the TV, install the latest **Nebula TV build N** APK from [Releases](../../releases) (the *lite* build is for slower boxes).
2. Open it and go to **Settings → Playlists → Add playlist**: choose **Nebula Organiser** (address and 6-digit code), an **M3U link** or **Xtream Codes**.
3. After that, Nebula can update itself from **Settings → Updates**.

## Building

Upload a new `NebulaTV-android-vNNN.zip` of the Android project to the repo root. The **Build Nebula TV APK** workflow builds the newest zip and publishes a release. Changes to `nebula_organiser/` and `repository.yaml` don't trigger an app build.

## Privacy and keys

- Provider logins stay on the TV (or inside Home Assistant with the organiser) and are never sent anywhere else.
- The TV's **control key** and the organiser's **private key** work like passwords: if one is shared, make a new one in settings.
- Remote control and the doorbell only accept commands that carry the control key.
