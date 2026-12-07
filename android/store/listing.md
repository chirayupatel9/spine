# Google Play store listing

Kept here so the listing lives with the app: `publish_listing.py` publishes the app name, the short and full descriptions below, and the graphics, `feature-graphic.png` (from `feature-graphic.html`), `screenshots/` (from `shoot.mjs`; phones 9:16, tablets 16:9) and `../store_icon.png` (a full square: Play rounds the corners). The workflow `play-listing.yml` runs it when they change on main. The other sections are filled in by hand in Play Console.

## App name (30)
Album Viewer

## Short description (80)
Your albums as spines on a wall. Plays your phone's music and YouTube Music.

## Full description (4000)
Album Viewer shows your music the way a record collection looks: a row of spines on a wall, each in its cover's colours. Tap a spine and the album comes out of the shelf, its record slides out of the sleeve, and it starts playing.

Where the music comes from
• Music on your phone. Album Viewer reads the albums saved on it, on your phone; nothing is uploaded.
• YouTube and YouTube Music. Connect your YouTube to bring in your playlists and liked music, or add any album or song by its link. They play in the YouTube Music app, as your own account.
• Spotify, for invited accounts only: Spotify lets apps like this one work for just a few people.
• New here? A demo shelf of well-known albums, with 30-second previews, shows how it works.

Playing
• A full-screen player: the cover lit up on the wall, its record turning while the music plays.
• Shuffle, repeat, and what's up next.
• Choose where it plays: this phone, headphones, or one of your Spotify speakers.
• A home-screen widget with the song and the controls.

Your shelf
• Arrange it by artist, decade, title, recently added, colour, or in your own order: hold a spine and drag it.
• Jump to a letter, search, and hide albums you don't want on the wall.
• On a tablet you see the whole wall. Wall mode fills the screen and keeps it on, for a tablet on a stand.

Sign in with Google and your shelf is the same on every device, and on the web at music.chirayupatel.dev.

No ads and no tracking. You can delete your account in Settings at any time.

## Category
Music & Audio

## Contact
Email: the developer account's address. Website: https://music.chirayupatel.dev

## Privacy policy
https://music.chirayupatel.dev/privacy (account deletion: https://music.chirayupatel.dev/delete-account)

## Sign-in details for Google's review
Username: none. Password: the server's `REVIEW_PASSWORD` (README, "Signing in"), pasted in Play Console by hand.

Instructions:
On the sign-in screen, tap "Use a password" (bottom right), enter the password, and tap Sign in. No username is needed. This signs in to an account made for app review, with the demo shelf: 34 albums with 30-second previews. Tap a spine to take the album out and play it; tap the bar at the bottom for the full-screen player. Music saved on the device appears after allowing access to audio files. Connecting YouTube needs a YouTube account of your own (read-only access), and Spotify works only for accounts the developer has invited (Spotify's limit for apps in development); neither is needed to use the app.

## Foreground service (media playback) declaration
Video link: `background-playback.mp4` in this folder, pinned to its commit on GitHub. Recorded in the Android emulator against a local server with the demo shelf: an album plays, the full player, Home, the media controls in Quick Settings (pause, play), and Android's "Active apps" list showing Album Viewer playing in the background.
