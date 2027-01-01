# Nebula Organiser

Keeps your Sky-style channel list and a tidy TV guide, and serves them to every Nebula TV.

1. Start the add-on and open **Nebula Organiser** from the sidebar.
2. **Settings & TV links**: enter your IPTV provider's server, username and password, pick your region, and tap **Save and refresh**.
3. Copy the **At home** link into Nebula: Settings → Playlists → add an M3U playlist.
4. To use it away from home, install the **Tailscale** add-on and use the **Away from home** link with your Tailscale address.

Your provider login stays inside this add-on. The TV links carry a private key; make a new one if a link is ever shared.

## Other countries and groups

- **USA** channels use DirecTV's numbers plus 1000 (CNN 1202, ESPN 1206), grouped as News, Sports, Kids and so on. Turn on *Also add US channels DirecTV doesn't have* to put the rest in the 1900s.
- **Ireland, Canada, Australia, New Zealand** each get a block (2001, 2101, 2201, 2301). Turn on any other country your provider has in **Settings & TV links → Other countries**, and it gets its own block.
- Sky's numbers stop at 999, so none of these clash. When you add a channel yourself, the organiser suggests a free number and warns you before you use one that's taken or belongs to Sky.
- **Groups** tab: make your own groups, rename any group, and move groups up or down to change the order on the TV. Use **Select** on the channel list to move several channels at once.
