---
title: Install Trinity Chat
description: Install Trinity Chat on macOS, Windows or Linux, or self-host the web app.
audience: user
contentChannel: release
productVersion: '0.10.0' # x-release-please-version
canonicalTopic: user-home
pageType: how-to
platforms: [web, desktop]
---

<!-- x-release-please-start-version -->

Trinity Chat is an end-to-end encrypted [Matrix](https://matrix.org) client. Release 0.10.0 is
available for macOS, Windows and Linux, and as a self-hostable web app (PWA). Android and
iOS apps are still in development.

After an update, Trinity Chat shows what changed once, when you sign in (and unlock, if App lock
is on) on the new version. To see it again, open Settings and choose **What's new**.

Downloads are attached to [the latest release](https://github.com/quwisky/trinity-matrix-client/releases/latest).

## macOS {#macos}

Apple Silicon, macOS 13 or later. With [Homebrew](https://brew.sh):

```bash
brew install --cask quwisky/trinity/trinity-chat
```

Or download the `.dmg` from the latest release. It is signed with a Developer ID and
notarized by Apple.

## Windows {#windows}

Download the `.exe` installer from the latest release. The installer is not code-signed
yet, so Windows SmartScreen shows "Windows protected your PC": choose **More info**, then
**Run anyway**.

## Linux {#linux}

x86-64 only. Download the `.deb` or the AppImage from the latest release. On Debian and
Ubuntu, prefer the `.deb`: AppImages need `libfuse2`, and recent Ubuntu releases restrict
the sandbox they rely on.

On Debian and Ubuntu:

```bash
sudo apt install ./trinity-chat_0.10.0_amd64.deb
```

With the AppImage:

```bash
chmod +x Trinity-Chat-0.10.0.AppImage
./Trinity-Chat-0.10.0.AppImage
```

The AppImage adds a hidden entry to `~/.local/share/applications` each time it starts, so your
browser can return to Trinity Chat after you sign in there.

Trinity Chat keeps your sign-in and encryption keys in your desktop's keyring (GNOME Keyring or
KWallet). Without one, it asks before signing in, because it would have to store them
unprotected on disk, and Security settings warns about it for as long as that lasts.
If the keyring is locked when Trinity Chat starts, Trinity Chat says so: unlock it, then choose
**Restart Trinity Chat**. Your account and its keys stay on the device.

## Desktop updates {#updates}

How a new version reaches you depends on how you installed Trinity Chat:

- **macOS app from the `.dmg`, and the Linux AppImage:** Trinity Chat downloads a new version in
  the background. When it is ready, a notification and **Help → Restart to Update** offer
  to restart. Trinity Chat never restarts on its own; if you don't restart, the update installs
  the next time you quit. To be told about new versions without downloading them, turn off
  **Settings → About → Download updates automatically**. This needs the macOS app to be in
  the Applications folder, and the AppImage to be in a folder you can write to; otherwise
  Trinity Chat only notifies you. An updated AppImage takes the new version's file name, so a
  launcher or link you made for the old file needs to point to the new one.
- **Homebrew:** run `brew upgrade`.
- **Windows and the Linux `.deb`:** a notification tells you about a new version and opens
  its download page. Install it over the version you have.

**Help → Check for Updates…** looks for a new version at any time. Where Trinity Chat updates
itself, it downloads the new version right away, also while **Download updates
automatically** is off, and asks you to restart when it is ready. On macOS that update
also installs the next time you quit, even with the setting off; an AppImage then waits
for **Restart to Update**. Elsewhere the menu item offers the download page. Trinity Chat and
Trinity Chat Next each follow only their own releases. Versions released before automatic
updates existed only notify you, so install the next version by hand once.

## Coming from Trinity {#coming-from-trinity}

Trinity is now called Trinity Chat, and Trinity Next is now Trinity Chat Next. They are the same
apps with new names: on the same device you keep your accounts, messages and settings, and you
stay signed in.

1. Make sure you have your recovery key. You shouldn't need it, but it protects your encrypted
   messages if something goes wrong.
2. Get the new app the way you got the old one:
   - **Homebrew:** quit the old app and run the [command below](#coming-from-homebrew).
     `brew upgrade` alone may not find the new app.
   - **Mac app from the `.dmg`, and the Linux AppImage:** choose **Help → Check for Updates…**.
     From version 0.9 on, the app updates itself and asks you to restart. If it offers the download
     page instead, quit it and install the new app from there.
   - **Windows and the Linux `.deb`:** quit the old app, then download the new one and install it
     over the old version.
   - **Web app on your own server:** the image is now called `ghcr.io/quwisky/trinity-chat-web`.
     The old one keeps getting updates. The zip is now called `Trinity-Chat-Web-<version>.zip`.
3. Start the new app. Your data moves by itself. If an AppImage updated itself, the data moves
   the next time you quit and start the app.
4. On a Mac, look in the Applications folder. If it has both Trinity and Trinity Chat, delete
   Trinity. If it has both Trinity Next and Trinity Chat Next, delete Trinity Next. With an
   AppImage you downloaded by hand, delete the old file.

Closing the window isn't enough to quit, because the app keeps running in the background. On a
Mac, press Cmd+Q. On Windows and Linux, open the **File** menu behind **☰** and choose the last
item, or choose **Quit** in the menu of the tray icon.

### With Homebrew {#coming-from-homebrew}

For Trinity:

```bash
brew update
brew reinstall --cask quwisky/trinity/trinity-chat
```

For Trinity Next:

```bash
brew update
brew reinstall --cask quwisky/trinity/trinity-chat@next
```

This removes the old app, installs the new one and keeps your data. Homebrew now has another
program called `trinity`, so our old names had to go. After this, `brew upgrade` works as before.
Don't add `--zap` to a Homebrew command: it deletes your data.

### If something looks wrong {#coming-from-help}

- **The old app opens instead of the new one.** It was still running. Quit it as described above,
  then start the new app.
- **The new app is empty or asks you to sign in.** Check that you have the matching one: Trinity
  became Trinity Chat, and Trinity Next became Trinity Chat Next. Then quit both the old and the
  new app, and start the new one again. If it is still empty, your old data is still on your
  computer. Don't delete anything, and [get help](#get-help).
- **You opened an older version again.** It looks empty, because your data is now in the new app.
  Your data is safe: quit the old app and start the new one.
- **The web app on an iPhone or iPad home screen has the old name.** It works as before, so you
  can leave it. Removing it can delete what it stored on the device, so have your recovery key
  ready before you remove it and add it again.

## Spell checking on the desktop {#spell-checking}

On Windows and Linux the desktop app can underline misspelled words. Switch it on with
**Edit → Check Spelling**; the menu is behind **☰** in the title row. If Trinity Chat already
downloaded a dictionary before this switch existed, it stays on until you switch it off
there.

The dictionary for your system's language doesn't come with Trinity Chat: while spell checking
is on, the app downloads it if it is missing, from a Google server (`redirector.gvt1.com`),
which sees your IP address. What you type is checked on your computer and isn't sent there.
If the download is blocked, words aren't underlined and the rest of Trinity Chat works as usual.
macOS uses its own spell checker and downloads nothing for this.

## Try Trinity Chat Next {#trinity-next}

Trinity Chat Next is the prerelease of the desktop app, for trying what comes next. It installs
beside Trinity Chat as a separate app with its own icon and data, so both can run at once. It
does not share Trinity Chat's sign-in: sign in to it as a new device.

Download it from a release marked **Pre-release** on
[the releases page](https://github.com/quwisky/trinity-matrix-client/releases), and install
it as described above for [macOS](#macos), [Windows](#windows) (including the SmartScreen
prompt) or [Linux](#linux) (`sudo apt install ./<downloaded-file>.deb` on Debian and
Ubuntu). On macOS you can also use Homebrew:

```bash
brew install --cask quwisky/trinity/trinity-chat@next
```

On Debian and Ubuntu, the prerelease's `.deb` installs as a separate package,
`trinity-next`.

## Web {#web}

Run the web app on your own server from the container image:

```bash
docker run -d -p 8080:8080 ghcr.io/quwisky/trinity-chat-web:latest
```

Then open `http://localhost:8080`. You can also serve the static files from
`Trinity-Chat-Web-0.10.0.zip` with any web server. For HTTPS, headers and updates, see
[Self-host a release](/developers/platforms/web-and-pwa/#self-host-release)
in the developer guide.

### Use one tab at a time {#one-tab}

In a browser, Trinity Chat runs in one tab at a time so your encrypted messages stay readable. If you
open it in another tab, that tab shows "Trinity Chat is open in another tab". Choose **Use here** to move
Trinity Chat to it, or close the first tab and the waiting tab starts by itself. A message that is still
sending gets up to five seconds to finish before Trinity Chat moves. If it hasn't reached your server by
then, the new tab sends a room message by itself, or shows it as failed with **Retry** [when it
can't](#waiting-to-send), and a thread reply goes back into the thread's message box. A file that
was still uploading isn't sent, so attach it again: the text you sent with it is back in the message
box. Trinity Chat doesn't move while the first tab is setting up encryption or shows a new recovery key:
save the key there, then choose **Try again**.

The web app needs a secure connection: HTTPS, or `localhost`. Opened over plain HTTP on another
address, it shows "Trinity Chat needs a secure connection" and doesn't start.

The desktop app always runs in one window, so this doesn't apply to it.

<!-- x-release-please-end -->

## Change the language {#language}

Trinity Chat is available in English and Hungarian. Choose the language on the sign-in screen or
in Settings › Appearance; **System default** follows your browser or device. The desktop app's
menus and the notifications shown while Trinity Chat is closed follow your operating system's
language instead.

## Catch up with the inbox {#inbox}

The **Inbox** button in the side rail lists what asked for your attention, so you can catch up
without opening every room that has an unread badge. Choose a row to open its room or thread at
that message. On a phone, the back arrow returns you to the same tab and place in the list.

- **Mentions** shows messages your notification rules highlight: @mentions, @room and your
  keywords. It includes mentions in encrypted rooms, which your server can't read. If this device
  doesn't have the keys for some messages, a line says how many couldn't be checked.
- **All** shows your server's list of notifications. Your server may only keep these for a short
  time.

Votes in polls and live-location updates don't alert you on your phone, unless **Notification text** is set to **Always hide**: then Trinity Chat reads nothing in a notification and can't tell them from messages.

When Trinity Chat can't be sure who sent an encrypted message, its notification says **New message**
instead of the text. The message itself has a warning mark in the conversation.

In a browser, Trinity Chat asks before it shows notifications: choose **Allow notifications** in
**System status**. If you blocked them, allow them for the site in your browser's settings.

An invitation raises a notification too, unless **When I'm invited to a room** is off in
**Settings › Notifications**. Choose it to open the room list, where you can accept the invitation.

The inbox refreshes when you open it and when you choose its refresh button, not while it's open.

**Settings › Notifications** has two switches. They apply to every account on this device, and
both start on.

- **Show the inbox** adds the Inbox button. With it off, there's no button, and Trinity Chat doesn't
  fetch or record anything for the inbox.
- **Keep a record of mentions on this device** lets the inbox show older mentions and mentions in
  encrypted rooms. With it off, the inbox uses only your server's list, and Mentions says that
  older mentions and mentions in encrypted rooms may be missing.

**What's stored.** For each mention, the record keeps the message's ID, its room's ID, its time
and the account it belongs to. It doesn't keep the message's text or its sender, and the inbox
fetches and decrypts the text when you open it. The record is stored unencrypted on this device,
like the room list, and keeps your newest 2,000 mentions per account, for up to a year. A
message dated in the future counts as sent when it arrived.

**What deletes it.** Trinity Chat asks first, or says so in its question, unless noted here.

- Turning off either switch deletes the record for every account on this device. Turning a switch
  back on starts an empty record, and can't bring back what was deleted.
- Removing an account, or deleting it, deletes that account's record. If you delete it on your
  sign-in provider's page, Trinity Chat says so as it opens the page, and deletes the record when it
  notices the account has gone.
- Signing in again so that this device becomes a new device deletes that account's record, once
  that sign-in succeeds. That includes signing in to an account already on this device, even when
  key backup holds every key. Cancel leaves everything as it was.
- **Erase all data on this device** deletes everything, including the record.
- Without asking, the inbox deletes a single row when its message was redacted, when this device
  shows you left or were banned from the room, or when your server answers that the message is
  forbidden or doesn't exist (a 403 or 404).

Your messages themselves are never deleted by any of these.

**Known limits.**

- **It's per device.** A new device or a fresh sign-in starts with an empty record, plus whatever
  your server still lists. The record isn't synced between devices.
- **It starts when you have this version.** Earlier mentions can't be recovered.
- **The first sync records nothing.** That covers the first sync after you sign in, and a start
  where Trinity Chat can't read its saved sync data. Mentions from those show only if your server still
  lists them.
- **Gaps in sync.** If your server skips messages because too many arrived while you were away,
  those mentions show only if your server still lists them.
- **Closed apps on phones.** Recording needs Trinity Chat to be running. A push notification doesn't
  record anything, so a mention is recorded when the app next syncs it.
- **Keys that arrive late.** Trinity Chat can only tell that an encrypted message mentions you once it
  can read it. If the keys arrive after you've restarted Trinity Chat, that mention isn't recorded. It
  shows only if your server still lists it.
- **Older messages in threads.** Scrolling back in a thread can add an older mention to the record.
- **A missing room.** A row is hidden while its room is missing from this device. If you left the
  room but this device never learned that, the row stays in the record until the 2,000-mention or
  one-year limit removes it. You won't see it, and it takes up one place in the record.
- **A server can end a session first.** If your server ends a session by deleting this device,
  Trinity Chat can't ask first. That account's record goes at the next start or sign-in.
- **Your browser can clear it.** Browser storage can be cleared without warning, so Trinity Chat can't
  tell you first.

## Your devices {#devices}

Settings › Devices lists every device signed in to your account. Devices that aren't verified are
under **Check these devices**, the verified ones under **Other devices**. Choose a device to see
when it was last used, its device ID and its IP address, and to:

- **Verify** it, if it's yours. Before you can verify another device, the one you are using has to be
  verified. If your account has no recovery yet, the device you are using offers **Set up recovery**
  instead.
- **Rename** it.
- **Sign out** of it, if you don't know it or don't use it any more. The device you are using
  doesn't offer this.

**Link a new device** signs in another device with a QR code, as described next.

## Sign in with a QR code {#qr-sign-in}

You can sign in on a new device by scanning a QR code with Trinity Chat on a device where you're
already signed in, instead of typing your password. If all goes well, the new device comes out
verified and can read your encrypted messages, because your signed-in device shares your
encryption keys with it.

**Which servers support it.** Your server must support signing in with a QR code (MSC4108)
and use an OAuth sign-in server, such as Synapse with Matrix Authentication Service (MAS) or
Tuwunel with its built-in OAuth server. On other servers, Trinity Chat doesn't show the option.
It also doesn't show it when you sign in again to reconnect an account already on this device,
or while it asks you to confirm a sign-in provider on another site than your server.
The signed-in device also needs your cross-signing keys: if Settings › Devices doesn't offer
**Link a new device**, choose that device under **This device** and verify it first, or choose
**Set up recovery** if it offers that instead.

**On the new device.** On the sign-in page, choose your server, then **Sign in with QR code**.
Trinity Chat shows a QR code and the time it expires. Finish every step before then, approval
included: on Synapse you have about a minute, so it helps to be signed in on your server's page
already. **Sign in another way** takes you back to the
other sign-in options at any step.

**On the signed-in device.** Open Settings › Devices and choose **Link a new device**, then
scan the code on the new device with your camera.

**Type the number.** The signed-in device then shows a two-digit number, and the new device asks
for it. Type it there and choose **Continue**, then choose **Continue** on the signed-in device.
If the new device doesn't accept it, choose **The number didn't work**, and nothing is shared. If the
new device asks for a number but your signed-in device doesn't show one, someone else may have scanned the
code: don't continue. Trinity Chat then asks you to approve the new device: choose **Open approval page**, and
approve it on your server's page in the browser. If that page asks for a code, enter the one
the new device shows. The signed-in device then shares your keys, says "Device linked", and
the new device opens your rooms.

**If it doesn't work.**

- **"The code expired."** or **"The sign-in took too long."** The code wasn't scanned, or the
  new device wasn't approved, before the time the new device shows. On the new device, choose
  **Show a new code** and scan again. The signed-in device may only say "Something went wrong.
  Try again or sign in another way."
- **"The codes didn't match, so nothing was shared."** On the new device: the number you typed
  isn't the one the other device showed. On the signed-in device: you chose
  **The number didn't work**, the devices couldn't agree on a secure connection, or the approval page
  the new device asked for isn't on your server. No keys were shared. Start again from the new device; if it fails again, someone else may have
  scanned or shown the code, so don't continue.
- **"Sign-in was cancelled on the other device."** The other device left the screen or
  cancelled.
- **"That device is already signed in."** on the signed-in device, or **"This account is
  already signed in on this device."** on the new device: the new device is already signed in
  to your account, so there's nothing to link. A new code doesn't help; sign in another way.
- **The new device signs in but asks you to verify it.** It signed in, but your keys didn't
  reach it, for example because the code expired just after you approved. Verify it the usual way, with your recovery key or another device.
- **"Lost connection. Check your network and try again."** One of the devices lost its
  connection to your server. Check both devices' network, then choose **Show a new code**.
- **"Your server doesn't support QR sign-in."** Sign in another way.

**Known limits.**

- When one device ends the sign-in because of the number, the other may show only "Something went
  wrong. Try again or sign in another way." instead of saying why.
- Only the new device shows a code. A signed-in device can't show one for a new device to
  scan.
- Element Web can't scan a code, so it can't link a new Trinity Chat device. Trinity Chat can link a new
  Element Web device (tested with Element Web 1.12.32 on Synapse with MAS); Element Web then <!-- not-trinity-version -->
  asks you to type the two-digit number too.
- Only the web app in a desktop browser has been tested. Signing in or scanning on a phone
  (Android or iOS) or in the desktop app hasn't been tested yet, and no Matrix app other than
  Element Web has been tried.

## Lock Trinity Chat on this device {#app-lock}

App lock hides the desktop or mobile app behind a lock screen until you unlock it. It's a
privacy screen for when someone else uses your computer or phone: it doesn't encrypt Trinity Chat's
data on disk, and it doesn't sign you out. Sync and notifications keep working while Trinity Chat is
locked. After the phone's first unlock, Trinity Chat's notification service can refresh an OAuth
account's session while the phone is locked. App lock isn't available in the web app. Trinity Chat Next
has its own App lock, with its own PIN.

**Turn it on.** Open Settings › Security and turn on **Lock Trinity Chat**. On a Mac with Touch ID,
confirm with Touch ID first; on Windows 11 with Windows Hello set up, confirm with Windows Hello
first. Then choose a Trinity Chat PIN of 4 to 16 digits (6 or more is better) and type it twice.
Every lock has this PIN as a backup. On Linux, on Macs without Touch ID, on Windows 10 and on
Windows without Windows Hello set up, the PIN is the only way to unlock. On Linux, App lock
needs your desktop's keyring (GNOME Keyring or KWallet) to keep the PIN; without one, Settings
says so and App lock can't be turned on. Changing App lock later, or turning it off, asks again
for the way you unlock: the system prompt (Face ID, Touch ID, Windows Hello, your fingerprint or
your phone's passcode) where you have one, or your PIN. One check covers further changes for a
minute while Settings stays open.

**Lock after.** Choose how long Trinity Chat waits after you leave it before it locks:
**Immediately**, **1 minute** (the default), 5 minutes, 15 minutes or 1 hour. On a
computer, **Immediately** is 10 seconds after the window loses focus, is minimized or is hidden.
Using a call or a widget inside Trinity Chat's window doesn't count as leaving it.
Trinity Chat also locks at once when your computer goes to sleep, and on macOS and Windows when you
lock the screen.

**In the Android and iOS apps (still in development).** Turning App lock on asks for Face ID,
Touch ID or your fingerprint first, or for your passcode on a phone with no face or fingerprint
set up (the prompt also offers your passcode or screen lock); then for a Trinity Chat PIN. If your
phone has no screen lock, the PIN is the only way to unlock; Settings suggests setting one.
**Immediately** locks as soon as you leave the app. A short time in Trinity Chat's own camera, photo
picker, share sheet or browser doesn't count as away: the timer starts once that view closes.
If one of them stays open for more than your chosen time plus five minutes, whether you are
still using it or have left Trinity Chat from there, Trinity Chat locks when you come back. Anything you
picked or recorded is kept and appears after you unlock.

While App lock is on, the app switcher on iPhone and iPad shows Trinity Chat's start screen instead
of your conversations. On iPad, the start screen may also show over Trinity Chat in Split View or Slide Over while you use
the other app. On Android, Trinity Chat's preview in recent apps is blank, and screenshots, screen
recording and screen sharing can't capture Trinity Chat; Settings › Security says so. Turning App
lock off brings all of these back. If Trinity Chat locks while one of its own sheets is still open,
on iPhone and iPad it closes it: the share sheet, the camera or a page in its browser. The photo
picker stays open over the lock screen, and shows only your own photos. On Android it closes a
page open in its browser, though Android 10 and later don't allow that once Trinity Chat is in the
background.

In the Android and iOS apps, a plain background shows for a moment when you come back to Trinity Chat,
while it checks whether to lock.

**Lock now.** Choose **Lock Trinity Chat** from the account menu (select your name at the bottom of
the sidebar), or, on a computer, from the **File** menu. You can also give it a shortcut in
Settings › Keyboard shortcuts; it has none until you choose one.

**Unlock.** Where you have a system prompt (Face ID, Touch ID, Windows Hello, your fingerprint
or your phone's passcode), choose the lock screen's **Unlock with…** button. The prompt also
opens by itself when you come back to Trinity Chat. It offers your phone's passcode or screen lock,
on a Mac **Use Password…** for your Mac's password, and on Windows your Windows Hello PIN.
Choose **Use PIN instead** to type your Trinity Chat PIN. If the prompt stops being available, for
example after you turn off your phone's passcode or Windows Hello, the lock screen asks for your
PIN. While Trinity Chat is locked, messages stay unread: Trinity Chat sends no read receipts until you
unlock. Notifications still arrive, including for the room you left open, and a notification or
link you open while locked opens once you unlock. A verification request from another of your
devices, or from someone else, also waits until you unlock; if it's cancelled or times out
meanwhile, Trinity Chat doesn't show it. On a computer, the window title shows only the app's name,
and Trinity Chat's own shortcuts, such as the quick switcher, do nothing; the menu's window and
system commands, such as Quit, Close, Edit, zoom and full screen, still work.

**Wrong PINs.** After 5 wrong PINs in a row, Trinity Chat makes you wait before the next try:
30 seconds, then 1 minute, 5 minutes, 15 minutes, and then 1 hour after each further wrong
PIN. The wait keeps counting if you quit and reopen Trinity Chat. Nothing is erased. On a phone, too
many failed Face ID, Touch ID or fingerprint tries make the phone itself wait or ask for its
passcode, as it does for any app; Windows Hello limits its own tries too. If the phone or
Windows Hello reports too many tries, the lock screen asks for your Trinity Chat PIN.

**Forgot PIN?** If you have a system prompt (Face ID, Touch ID, Windows Hello, your fingerprint
or your phone's passcode), unlock with it and set a new PIN with **Change PIN** in Settings ›
Security. Otherwise the only way back in is **Erase all data on this device**. That signs out
every account on this device, and encrypted messages are lost unless you have your recovery key
or another signed-in device. It also turns App lock off, so a system prompt such as Windows
Hello no longer unlocks Trinity Chat until you turn on **Lock Trinity Chat** in Settings › Security again.
Keep your recovery key safe before you turn App lock on.

**"Trinity Chat can't read your PIN right now".** Trinity Chat keeps the PIN in your system's secure
storage. If that storage can't be read, for example while a Linux keyring is locked, the lock
screen offers **Retry**, the system prompt where you have one, and
**Erase all data on this device**. Unlock your keyring, then choose **Restart Trinity Chat**.
The desktop app offers that button next to **Retry**.

## Sessions nobody verified {#unverified-sessions}

Once you have verified a person, Trinity Chat sends the keys to your messages and calls only to the
sessions that person has verified. The same goes for your own account on a device you have
verified. A session that isn't verified can't read what you send from then on, and a notice in
the room names whose session it is. If it is yours, choose **Review sessions**. In the list that
opens, choose the device, then **Verify** or **Sign out**. If it is someone else's, ask them to
verify it on one of their other devices: it can read new messages after that. During a call, it also
has to leave and join again.

If a person you verified gets a new encryption identity, for example because they reset it,
Trinity Chat stops sending messages in the encrypted rooms you share until you verify them again or
withdraw the verification. If your own identity changed, it stops in all encrypted rooms until
you verify this device. A notice in the room says so. In a call, you and that person can't hear
or see each other until then. After you reset your own identity, people you had verified need
to be verified again too. The notice says so on the device where you reset it. On your other
devices it says that their identity changed. If you didn't expect the change, ask the person
another way first.

People you haven't verified still receive your messages on all their sessions.

## Replace a lost recovery key {#lost-recovery-key}

If you've lost your recovery key but still have a working device, open Settings › Security there
and choose **I've lost my recovery key**. This resets your identity: you get a new recovery key,
the message backup on your server is replaced, and your other devices must be verified again.
If your account has no password, because you sign in through a provider, Trinity Chat opens a page in
your browser to confirm the reset. When you have finished there, come back and choose **Reset
identity**.

## Messages sent while you were signed out {#signed-out-messages}

When you set up recovery, enter your recovery key or reset your identity, Trinity Chat asks your
server to keep an encrypted stand-in device for you. If you set up recovery in an earlier
version of Trinity Chat, this starts the next time you do one of those. People who message you while none of your devices is signed in encrypt to it, so when
you sign in again and enter your recovery key, those messages can be read. It needs a
server that supports dehydrated devices (MSC3814), such as Synapse with the feature turned on,
or Tuwunel. It isn't listed in Settings › Devices, and resetting your
identity replaces it.

## Reset a forgotten password {#forgot-password}

On the sign-in page, choose your server, then select **Forgot password?**. Enter an email address
on your account and choose **Send link**. Open the link in the email and confirm, then return to
Trinity Chat and choose a new password. Trinity Chat then takes you back to sign in.

This needs an email address on the account, so add one under [Email addresses](#email-addresses)
while you can still sign in. **Sign out of all devices** is on by default. Clear the box to keep
your other devices signed in. If you leave it on, a device without a key backup loses access to its
encrypted messages. An account that signs in through a provider resets its password there, not in Trinity Chat.

## Email addresses {#email-addresses}

Settings › Account has an **Email addresses** group, above **Delete account**. It lists the
email addresses on your account. Your server can use an email address to reset your password.
Phone numbers have [their own group](#phone-numbers) below it.

**Add one.** Choose **Add email address**, type the address and choose **Send link**. Trinity Chat sends
a link to that address. Open the link first, then come back to Trinity Chat and choose **Continue**. If your
server asks, type your password; an account without a password confirms in the browser instead.
The address then appears in the list.

If you choose **Continue** before you open the link, Trinity Chat asks for your password and then says
the link hasn't been opened. Open the link and choose **Continue** again; you don't need to type
your password a second time.

**Let people find you.** An identity server lets people who know your email address or phone
number find you on Matrix. Choose **Identity server** under **Finding you**, type an address and choose
**Use this server**. Then choose one of your addresses and turn **Let people find me** on. The list
says which addresses people can find you with.

Once you choose a server with **Use this server**, Trinity Chat signs in to it with your Matrix ID and
asks, using hashed lookups, which of your addresses it lists. A server your homeserver only suggests is
already filled in, but isn't contacted until you choose **Use this server** or turn **Let people find
me** on. Trinity Chat sends an address in plain form only when you turn **Let people find me** on for
it, or when it asks the server to stop finding you by it. If the server has terms, Trinity Chat shows
them first and you choose **Accept** or **Not now**; if the server was only suggested, it becomes your
choice only once you accept. The server then emails a link to the address; open it, then choose
**Continue**. Turn **Let people find me** off to stop people finding you by that address.

To stop using the server, choose **Identity server**, then **Turn off**. Changing or turning
off the server first stops it finding you by every address you published (if Trinity Chat can't tell
which, by every address on your account), and Trinity Chat asks you to confirm. If the server can't do
that, Trinity Chat asks whether to go ahead anyway; the server may then still let people find you by
your addresses.

**Remove one.** Choose the address, then **Remove**, and confirm. This also stops the identity
server finding you by that address. If that can't be done, Trinity Chat says the identity server may
still let people find you by it.

If your server doesn't allow changes, you can't add or remove addresses, and the page says so. If you
sign in through a provider, you manage your password and addresses at the provider. Settings › Account
then has only **Manage account** and **Delete account**, which open the provider's page in your browser.

## Phone numbers {#phone-numbers}

Settings › Account has a **Phone numbers** group under **Email addresses**. It needs a server that
can send text messages, which many can't; Trinity Chat tells you when you try to add a number. The
group is hidden if you sign in through a provider, or if your server doesn't allow changes and
has no number for you.

**Add one.** Choose **Add phone number**, pick the country, type the number and choose **Send
code**. Your server texts a code to the number. Type the code and choose **Continue**; choose
**Resend** for a new one. If your server asks, type your password.

**Let people find you.** Once you use an identity server, choose a number to find its **Let people find
me** switch, as with [email addresses](#email-addresses). The identity server texts its own code to the number;
type it and choose **Continue**.

**Remove one.** Choose the number, then **Remove**, and confirm.

## Find a room's media and files {#media-and-files}

Open the ⋮ menu in a room's header and choose **Media and files**. The **Media** tab shows the
room's images and videos by month, newest first; the **Files** tab lists its files and audio;
the **Links** tab lists the web links in the room's messages, each with who sent it and when.
A link opens in your browser as it does from the chat.
Open, play or download each one as you would in the chat, or choose **Show in chat** to go to
the message it came with. A message too far back for the chat to scroll to opens in the panel
instead, with the messages around it; **Back to media and files** returns to the list. A photo
opened from the **Media** tab has **Previous photo** and **Next photo** buttons (or use the
arrow keys, or swipe) to go through the room's photos; **Next photo** goes to the older one.

To find one attachment or link, type part of its filename, of its address or of its sender's
name or user ID in the filter above the tabs; it narrows every tab, and upper case and accents
make no difference.
While you filter, the photo buttons go through the photos that match. The filter looks only
at the history Trinity Chat has read so far: if nothing matches, choose **Look further back** and
it takes in the older attachments and links as they arrive.

The view keeps up with the room while you have it open: a new attachment or link appears at
the top, one that is deleted goes, and a message that is edited shows the links it has now.
A message that had no link until it was edited is listed the next time the list is read.
Links to rooms, people and messages on Matrix, links in a photo's caption and links hidden as
spoilers are not listed.

Trinity Chat reads the room's history a part at a time. If what you are looking for is older,
choose **Look further back**. In an encrypted room Trinity Chat has to decrypt each message to see
whether it carries an attachment, so a room with few attachments takes more of these steps,
and messages this device cannot decrypt are counted but not shown. Voice messages are not
listed.

## Write with rich text (experimental) {#rich-text}

The message box normally shows formatting as Markdown: `**bold**`, `- item`. With
**Settings › Experimental › Rich text composer** on, it shows the formatting itself as you
write. The switch applies to every account on this device and starts off. Messages are sent
the same way as from the Markdown box, and you can turn the switch off at any time without
losing a draft. People receive what the editor shows, apart from the limits listed below.

In either box, a paragraph, list item or table cell with several hundred pieces of bold, italic
or strikethrough text is sent without them. In the Markdown box its `*`, `_` and `~` stay as
you typed them, and the preview shows that.

- **Format** with the Format button or the same shortcuts as before: bold, italic,
  strikethrough, inline code, code block, quote, bulleted list and link. **Link** asks for the
  address; an empty address removes the link. With nothing selected, the address itself
  becomes the link.
- **Start a block by typing**, at the start of a paragraph, `- ` for a bulleted list, `1. ` for a numbered list, `> ` for a
  quote or three backticks for a code block. Inside a list, Tab moves an item a level in and
  Shift+Tab a level out.
- **Enter** sends and **Shift+Enter** starts a new line, as in the Markdown box. Press
  Shift+Enter twice for a new paragraph, or to leave a quote. On a phone, Enter starts a new
  line and the Send button sends. To write below a code block, press Ctrl+Enter (Cmd+Enter on
  a Mac), or the new-line key after two empty lines at its end.
- **Symbols you type stay symbols.** `*`, `_` or `#` typed in the editor are sent as those
  characters, not as formatting; use the Format button, a shortcut or the block starts above.
  Web addresses still become links.
- **Mentions, emoji shortcodes and commands** work as before: type `@`, `:` or `/`.
- **Undo and redo** with Ctrl+Z and Ctrl+Shift+Z (Cmd on a Mac).
- **Pasting** keeps the formatting listed above and drops everything else, such as images,
  colours and fonts.

**Known limits.**

- Spaces at the start or end of a line, and at the edges of bold, italic, strikethrough or
  inline code, are not sent.
- Bold, italic or strikethrough that ends in punctuation directly before a letter, or starts
  with punctuation directly after one, is sent with a space there: **note:**this arrives as
  **note:** this. When it starts or ends in an emoji or a symbol such as `&` or `>` right
  beside a letter, or italic and bold overlap inside one word, that paragraph, or the list
  or quote it is in, is sent without bold, italic and strikethrough. No text is lost.
- A web address you write out is sent whole and unformatted: bold, italic or a link on part of
  it is dropped. An address typed inside `<…>`, backticks or `[text](…)` is sent as that text,
  not as a link. So is an address containing `*` or `~` with the same symbol typed around it,
  and an address directly followed by a code such as `&amp;`; in a list or a quote, so are the
  other addresses in that list or quote.
- In a draft that defines link references (a line such as `[1]: https://…`), a `[1]` you type
  is sent as those characters, not as a link to it.
- Headings, tables, task lists, images and HTML can't be edited as rich text. A draft or a
  message you edit that contains them shows that part as its Markdown, in a dashed box. You can
  change the text there, and it is sent as written.
- A code block or an HTML comment that was never closed takes in what you type below it when
  the draft is opened again, as it does in Markdown mode.
- A message with Windows line endings, longer than 20,000 characters, or with more than about
  500 paragraphs or a few hundred pieces of bold, italic or strikethrough text, is shown as Markdown in
  one dashed box. In a long message with many formatted paragraphs, the later ones may be
  shown that way too.
- A mention shows as `@Name`, not as a pill, until it's sent.
- It hasn't been tested on phones or with input methods for Chinese, Japanese or Korean.

## Emoji, stickers and GIFs {#emoji-stickers-gifs}

Press the smiley button in the message box to open the picker. It has a tab for emoji, one for
stickers where the room has any and you may send them, and one for GIFs when GIF search is set up
in **Settings › GIFs**. Type in its search field to find something by name. On a phone the picker
opens as a sheet from the bottom.

- **Skin tone.** Press the hand button on the emoji tab to choose the tone your emoji get. It is
  remembered on this device. To use another tone just once, right-click an emoji or press and
  hold it.
- **Favourite GIFs.** Press the star on a GIF to keep it under **Favourites**, and press it again
  to remove it. On a phone, press and hold the GIF instead. You can keep up to 100: the next one
  replaces the oldest. Favourites are saved in your account, so you have them on your other
  devices too, and **your homeserver can read them**. The list under **Recent** is kept only on
  this device.
- **What the GIF service sees.** The GIF tab gets its GIFs from the service as soon as it opens,
  and sends it what is in the search field, also when you typed it on another tab. The picker
  opens on the tab you used last. Trinity Chat saves only which GIFs you chose, not the pictures.
  When you open **Favourites** or **Recent**, it asks the GIF service for those GIFs, so the
  service sees which ones you have there.
- **Sticker suggestions.** When your message is just one emoji and the room has stickers that
  match it, up to five of them show above the message box. Choose one to send it instead of the
  emoji. To send the emoji itself, press Enter or the Send button as usual. Esc, or
  **Hide** on a touch screen, puts the suggestions away until you change the text. On a
  keyboard, the up arrow moves to them, and the down arrow or Tab moves back.

## Send a message later {#send-later}

Write a message, open the **+** menu beside the message box, choose **Send later**, pick a
date and time and choose **Schedule**. **In an hour**, **Tomorrow morning** and **Monday
morning** (both 9:00) fill in the time for you. Your homeserver holds the message and sends it at that time, also when Trinity Chat
is closed. A bar above the message box counts the messages you have scheduled in the room:
choose **Show** to list them, **Send now** to send one at once, **Edit** to change its text
or time, or **Cancel** to drop it.

**Edit** schedules the changed message first and cancels the old one after, so your
homeserver always holds the message. If the old one was sent or cancelled meanwhile, or could
not be cancelled, Trinity Chat tells you and the changed message stays scheduled: cancel the one
you do not want in the list. A message that is sent within ten seconds can no longer be
changed. If you leave the text alone, the message is sent exactly as it was scheduled; a
changed text is read again as you would type it, so keep the `/spoiler`, `/plain` or `/me`
it opens with, and a mention you keep still notifies that person. You cannot add a mention
there. For a message with formatting Trinity Chat cannot type again, such as one scheduled in
another app, only the time can be changed, and **Edit** is not offered for anything that is
not a plain text or `/me` message.

A reply can be scheduled too: choose **Reply** on a message, write your answer and choose
**Send later**. So can a message in a thread, from the **+** menu of the thread's own
message box. The room's list shows all of the room's scheduled messages and says which one
answers whom and which is in a thread; the list above a thread's message box shows that
thread's only. **Edit** keeps a reply a reply and a thread message in its thread. If the
message you answered was edited or deleted since, only the time of your reply can be
changed. A scheduled reply is still sent when the message it answers has been deleted:
cancel it first if you do not want it sent.

Only text messages can be scheduled, not edits or attachments. **Send later** is in the menu only
when your homeserver supports delayed events, and stays greyed out until you have written
something; see
[Server requirements](#server-requirements). The server also sets how far ahead a message
can be scheduled, and Trinity Chat tells you when a time is too far away.

In an encrypted room the message is encrypted when you schedule it, with the keys the room
has at that moment. People who join the room and devices that are added before it is sent
cannot read it, and people who leave before it is sent may still hold its key.

A message scheduled before a room was encrypted is still sent as plain text after encryption
is turned on. The list marks it **Will be sent unencrypted**: edit and save it, or cancel it and
schedule it again.

## Messages waiting to send {#waiting-to-send}

A message you send without a connection shows "Waiting to send" and goes out by itself when you
are back online, also after you restart Trinity Chat. It stays failed with **Retry** instead if it is
more than a day old, or if you left the room since, even if you joined it again. After a restart it
also stays failed if Trinity Chat can't tell whether your server already has it, for example because you
wrote in the room from another device meanwhile. A thread reply goes back into the thread's message
box instead.

Files aren't kept. If you close Trinity Chat or a thread before a photo with a caption is out, the
caption goes back into the message box, and Trinity Chat tells you there to check whether the photo was
sent.

## Export a conversation to a file {#export-conversation}

Open the ⋮ menu in a room's header and choose **Export conversation**. Choose which messages
to export (everything, those since a date, or the newest ones up to a number you give) and a
format, then choose **Export**. Trinity Chat reads the messages from the server, shows how many it
has read, and saves one file as your browser or device saves any download. **Cancel** stops
it.

- **Plain text** has one line for each message: the time in UTC, the sender's user ID and
  name, and the text. An edited message shows its latest text and is marked as edited; a
  deleted message is marked as deleted. The further lines of a long message are indented.
- **Web page (HTML)** is one file that opens in any browser without a connection and reads
  like the conversation: the room's name and the range you chose, then the messages by day.
  Each message starts with its sender's user ID and the time in UTC, then the sender's name
  in brackets; the ID comes first because a name is the sender's own choice. Everything the
  message says sits below that in a block marked by a line on its left, so nothing written
  in a message can pass for another sender or a new day. Formatting is kept, except the
  colours a sender chose. A reply quotes the start of the message it answers and links to
  it, and an edited or deleted message is marked. A link or typed address is followed by its
  real address whenever its words do not name exactly that address. A spoiler stays hidden
  until you point at it, select it or move to it with the keyboard, and stays hidden in
  print; the file hides it with styling only, so a program that ignores the page's styles
  shows it, as the plain text and JSON formats do.
  A photo or file is a line with its name and type; pictures inside a message show as their
  description. The page runs no scripts and loads nothing from the internet. Writing a long
  conversation takes a while; the dialog shows how far it is, and **Cancel** stops it.
- **JSON** has each message's content with its sender, time and event ID, for other tools to
  read.

Messages this device cannot decrypt are exported marked as undecryptable; Trinity Chat first waits
a few seconds for their keys, as those from your key backup arrive after the messages. A
deleted event in an encrypted room is marked as a deleted event, because nothing left of it
says whether it was a message, a reaction or an edit; it does not count toward a number of
newest messages. A message that carries a warning mark in the conversation, such as **Not
encrypted**, carries the same warning in the file. Reactions, attachments and notices such as someone joining are not
exported; a photo or file appears by its name only, without its address or key. One export
holds up to 50,000 messages, counted back from the newest.

The exported file is not encrypted, even when the room is. Anyone who gets the file can read
the messages in it, so keep it somewhere you trust.

## Watch a ban list {#ban-lists}

Some communities keep a ban list: a room that names people and servers they recommend
banning, each with a reason (a Matrix "policy list", the kind moderation bots such as Mjolnir
and Draupnir use). Trinity Chat can watch such lists and mark who is on them. That is all it does:
it never bans, removes or hides anyone for you, and a listed person's messages stay visible.

Open **Settings › Privacy › Ban lists**, enter the list's room address (`#list:example.org`,
a room ID or a `matrix.to` link) and choose **Watch**. If you are not in the list's room yet,
Trinity Chat asks before joining it: everyone in that room can then see your user ID. **Remove**
stops watching a list; you stay in its room until you leave it yourself.

Someone on a watched list has a shield mark in the member list, and their card says **On ban
list**, with the list's name and its reason. When it is their whole server that is listed, the
card says so. In a room where you may ban people, the mark offers **Ban…**, which opens the
usual ban confirmation with the list's reason filled in for you to keep or change.

The lists belong to the account that watches them and follow it to your other devices. They
are kept where Mjolnir and Draupnir keep theirs, so a bot signed in as the same account watches
the same lists. The reason and name are written by whoever runs the list, and Trinity Chat has not
checked them. Trinity Chat reads ban recommendations only, up to 20 lists and 5,000 rules in each,
of which 500 may be patterns with `*` or `?`. It skips rules that name someone only by a hash
and patterns with more than four `*`, and it never marks your own account.

## Voice and video calls {#calls}

Open a room and choose **Start call** in its header, then
**Voice call** or **Video call**. Trinity Chat opens Element Call over the conversation. In a
group room, check your camera and microphone there and choose **Join call**; in a direct
chat the call starts straight away and rings the other person. When a call is running in
the room, the header's call button is an icon button named **Join call · 3** (the number of
people in it), which shows when you point at it, and its menu offers **Join with voice** or
**Join with video**. The button is hidden while you are in that room's call. Calls work with
people using Element Web and other clients that use Element Call (MatrixRTC), and they are
end-to-end encrypted.

In a room with just the two of you, the call menu also has a **Compatible call** section with
**Voice call** and **Video call**, marked "For people on apps without group calls". Use it to
call someone whose app has no group calls. Calls from those apps ring in Trinity Chat too, and you
can answer or decline them like any other call. These calls show in the conversation as
**Missed call**, **Call declined** or **Call ended**.

In a room with a Jitsi widget, the call menu also has a **Jitsi call** section. **Join Jitsi
call** opens the conference in your browser, and the menu names the server it opens. Trinity Chat
does not show Jitsi calls inside the app or start new ones. Whoever added the widget chose
that server, so check its name before you join. A Jitsi call that needs a sign-in
from your homeserver cannot be joined from Trinity Chat; the menu says so. Room settings ›
**Widgets** has the same **Join Jitsi call** action on the widget. A Jitsi widget that does
not name its server and conference is shown as not supported.

The call keeps going when you leave the room, and with Settings open. It moves to a card in
the sidebar above your account. The card shows the call's video, the room name with the number
of people and how long you have been in the call, **Return to call** and **Hang up**. Choose
the room name to go back to the call. **Hide video** keeps the call's sound; the video is
hidden by default in a narrow window. Where the sidebar isn't on screen, such as a narrow
window with another room open, a one-line strip at the top of the app shows **Call in**
and the room name, with **Return** and **Hang up**. Starting a call in another room asks you
to leave the current one first. Switching account or signing out ends the call.

When someone calls you in a direct chat, Trinity Chat shows who is calling with **Join** and
**Decline**, and plays a ring tone unless notification sounds are off. With more than one
account signed in, the prompt says which account is being called, and **Join** switches to
it. If you are in a call, **Join** asks you to leave that one first. When a second call takes
over the prompt, its buttons wait a second, so a press meant for the first call does nothing.
The ring stops when the caller hangs up, when you answer on another device, or after at
most two minutes. Calls in group rooms don't ring. The conversation shows a line such as
"Alice started a video call", and the room list shows a phone icon on rooms with a call going
on. Trinity Chat doesn't ring while it is closed, and a browser may keep the ring tone silent until
you have clicked in the page.

Trinity Chat doesn't ring for an account that has the switch for calls, or all notifications,
turned off in **Settings › Notifications**. That counts on all your devices with Trinity Chat;
another app may still ring. The caller isn't told. With only the switch for calls off, a phone or
browser can still show a notification for a call while Trinity Chat is closed or in the background,
because the server often can't tell that it is a call.

In the Android app, a call keeps running when you switch to another app or turn the screen
off. A **Call in progress** notification shows while it does, with **Hang up**. Android asks
for the camera and microphone the first time; if you refuse, you join without sending sound
or video. The iOS app is set up to keep a call's sound running in the background, but this
has not been tested on a device yet. Neither app rings while
it is closed or the phone is locked.

In the desktop app, the call's screen-share button shares a screen or a window. Trinity Chat lists
your screens, then your windows, in a menu, even when there is only one; choose one to start
sharing, or press Esc or click outside the menu to cancel. Trinity Chat shares only the picture,
without sound. On Linux with Wayland, the system asks you what to share instead, and Trinity Chat
shares what you chose there. On macOS 15 and later, macOS shows its own picker instead of the
menu, and what is shared, sound included, is up to that picker. macOS also asks you to allow Trinity Chat under System Settings › Privacy & Security › Screen
Recording (Screen & System Audio Recording on macOS 15) the first time; reopen Trinity Chat after
allowing it. The desktop app's screen sharing has not yet been tried on Windows or macOS.

If the call can't start,
Trinity Chat shows "The call could not start" with **Close**, in the card or the strip: your server may not be
set up for calls (see [Server requirements](#server-requirements)). If the server reports that it
offers no call service (its `/rtc/transports` list is empty), the call button is disabled and
says "Your server isn't set up for calls"; other servers find out when a call starts.

In rooms Trinity Chat creates, every member can join calls. In other rooms, a member needs
permission to send `org.matrix.msc3401.call.member` state, which a room admin can grant.

## Share into Trinity Chat from another app {#share-into-trinity}

In the Android and iOS apps, Trinity Chat appears in other apps' share sheets. Share a link, text,
photos or files to it, pick the room or chat, and what you shared is put in that conversation's
message box: text in the draft, files as attachments. Nothing is sent until you press **Send**,
so you can add a caption or remove a file first. Cancelling the picker drops the share.

On iPhone and iPad, the share sheet says "Saved for Trinity Chat" and stays in the app you shared
from: open Trinity Chat yourself, and it asks for the room or chat then. Trinity Chat takes up to 20
photos, 10 videos or 10 files in one share; with more selected, it is missing from the share
sheet. A share you have not put in a room or chat after seven days is
deleted.

A file larger than your server's upload limit is left out, and Trinity Chat says so. If
[App lock](#app-lock) is on, you unlock first.

The web app receives links and text, not files, once you install it from Chrome, Edge or
another Chromium-based browser, on Android or on a computer whose system has a share sheet.
Safari and Firefox do not offer installed web apps as share targets, so this does not work on
iPhone or iPad. If you are signed out, sign in and the picker opens afterwards. The desktop
app does not receive shares yet.

## Manage your own server {#server-administration}

If you are an admin of your homeserver, you can handle reports, people's accounts, rooms and sign-up
codes in Trinity Chat, without a separate admin tool. This is for people who run a server; a room's admins
manage their room in its settings. It is off by default, and while it is off Trinity Chat asks your
server nothing about it.

Open **Settings › Server** and turn on **Server administration**. The switch applies to this
device. Trinity Chat then asks the server of each signed-in account whether that account is an admin,
and shows the answer in the account's part of the page:

- **Open server admin**: the account is an admin. Choose it to open the admin area.
- **Not an admin on this server**: the server says this account isn't an admin.
- **Sign in as admin**: people sign in to this server through Matrix Authentication Service (MAS),
  which gives admin rights only to a separate sign-in. Trinity Chat can't know who is an admin there, so
  it shows this to everyone. What the separate sign-in does is described below.
- **Admin access needs a separate sign-in that Trinity Chat doesn't support yet**: this server has a
  sign-in page of its own (OAuth 2.0) that isn't MAS, and it didn't accept your account as an admin.
  People who aren't admins see this too. If you are one, use the server's other admin tools for now.
- **This server's admin interface isn't available from here**: the server has no admin interface
  that Trinity Chat knows, or whoever runs it keeps the interface closed to the internet, which is
  common.
- **Couldn't check**: the server didn't answer properly. Choose **Try again**.

Trinity Chat remembers the answer until you restart it. **Check again**, under the switch, asks once
more, for example after someone made you an admin.

The admin area always shows which server and account it works with. If you are an admin with
several accounts, choose the account there to change to another; your rooms stay on the account
you were using. An account on a server that uses MAS is in that list only while it has admin access;
start its sign-in from **Settings › Server**.

On a server that uses MAS, the admin area first explains the separate sign-in. Choose **Sign in as
admin** there. Your server's sign-in page opens and shows what Trinity Chat asks for. Choose **Continue**,
and you come back to the admin area. If you aren't an admin, the sign-in page says so; go back to
return to Trinity Chat. Sign in as the same person as in Trinity Chat. If you sign in as somebody else, Trinity Chat
names both accounts and doesn't give you access.

If the sign-in page is on another site than your server, Trinity Chat names both and asks you first, every
time. Continue only if you know that your server uses that site. A dishonest server could send you to
the sign-in page of another server that you manage, and would then get your admin rights there.

This admin access is separate from your chats and adds no device to your account. Trinity Chat never saves
it, so it ends when you close or reload Trinity Chat. In a browser, signing in as admin with another
account, or adding an account through a sign-in page, reloads Trinity Chat and ends it too. Your server's account page may still list it among
your sessions then, but nobody can use it any more. To end it sooner, choose **End admin access**,
the last row in the list of sections, or on the page itself if Trinity Chat couldn't check your access. That also removes it from your server's account page. It also ends when you sign out of the account or turn off **Server administration**. Your chats go on as
before. If your server ends the access, the admin area says "Your admin access has ended", and you
can choose **Sign in as admin** again.

On these servers, MAS keeps the accounts and sign-up codes, so Trinity Chat can only manage them through
MAS's own admin interface. That is off unless whoever runs the server turned it on. While Trinity Chat
can't reach it, a person's page and **Sign-up codes** say "Accounts and sign-up codes can't be
managed here", and locking, **Reset password**, **Deactivate account**, **Reactivate account**,
**New account** and **New code** are missing. Choose **Try again** once the interface is on. The rest
of what is described below works without it, such as reports, suspending someone, their devices and
rooms. Devices you sign out then may come back, though, and Trinity Chat says so.

With the interface on, accounts work as described below, with these differences:

- **A lock can take two minutes to start.** Until then, the person's apps may go on working. Then
  the apps may sign them out rather than wait for you to unlock the account. An app that is signed
  out loses its keys, so without a key backup the person may no longer be able to read their older
  encrypted messages. Once you unlock the account, they can sign in again.
- **Deactivating never erases the person.** A server can also be told to erase someone when their
  account is deactivated. Trinity Chat never asks for that. The person is signed out and removed from all
  rooms, and what they wrote stays unless you remove it first.
- **Signing out devices doesn't sign out the person's browser.** The devices stay out, but a browser
  that is signed in at your server's sign-in page stays signed in there, so whoever uses it can sign
  in to an app again without a password. **Reset password** with **Sign out all their devices** on
  ends that too. It also ends every access token that an admin of your server made for the account,
  for example for a bot. A token without a device can go on working for two minutes.
- **MAS may not know an account**, for example one that a bridge made. Such an account can't be
  locked, deactivated or given a password, and its page says so.
- **An account can be without a password.** Trinity Chat creates the account first and sets its password
  after that. If your server finds the password too weak, or doesn't set it for another reason, the
  account is there all the same. Trinity Chat opens its page and says that it has no password yet. Nobody
  can sign in to it until you choose **Reset password** there and type a better one. If the answer
  got lost, Trinity Chat says that it isn't certain, and resetting the password settles it.
- **Your server may not use passwords at all**, for example because people sign in through another
  service. **New account** and **Reactivate account** then don't ask for a password, and **Reset
  password** is missing.

If you run such a server, MAS decides who is an admin. The command `mas-cli manage promote-admin`,
followed by a username, makes someone one. To turn on MAS's admin interface, add the `adminapi`
resource to a listener that people's browsers can reach;
[MAS's documentation](https://element-hq.github.io/matrix-authentication-service/topics/admin-api.html)
shows how.

**Reports** has two lists, newest first: **Messages** and **People**. Each report shows who it is
about, the reason given and who reported it. Choose **Load more** for older ones. Reports about
rooms are missing, because servers don't list them. Some servers keep no lists at all, and Trinity Chat
then says "This server doesn't offer reports."

Open a report to deal with it:

- **Read the message.** The report shows the message's text, or the name of a photo or file with its
  caption. The server doesn't say whether the message was edited later, so a note under it reminds
  you: "If this message was edited, the change isn't shown here." A message can carry a second text
  that most apps show instead; if it differs, you see it too, under **How most apps show it**. If the
  report is about an edit, you see the text after the edit. Apps that don't support edits show a text
  of their own; if that differs, it is there too, under **How apps that don't support edits show it**.
  If your account is in the room, **Open message** goes to the message there, and switches to that
  account if you were using another. An encrypted message can only be read from inside the room, and
  the report says so if you aren't in it. The text of a deleted message may stay visible to admins
  for some days, and until then **Open message** may lead to a message that is already deleted.
  After that, the report says the message is no longer on the server.
- **Suspend the person.** With **Suspended** on, they can read messages but not send any. Trinity Chat
  asks first, and you can turn it off again. The switch is missing for your own account and for
  people from another server, which the report names. It is also missing when Trinity Chat can't read
  the person's account, or when the server doesn't say whether they are suspended.
- **Look at the person's account.** **View user** opens their page, described below. It is missing
  for people from another server.
- **Look at the room.** **View room** opens the room's page, also described below. Reports about
  people don't have it.
- **Dismiss the report.** **Dismiss report** deletes it from the server for every admin, after
  asking you. The person and what they wrote stay as they are. Suspending someone doesn't dismiss
  the report.

**Users** lists the accounts on your server. Search by name or user ID to find someone. Locked
people stay in the list, marked **Locked**. Deactivated people are hidden until you choose
**Show deactivated users**, the button in the search field.

**New account**, beside the heading, creates an account for someone. Type a username, a display name
if you like, and a password. The username becomes part of their user ID and can never be changed. A
deactivated account keeps its username, so nobody else can have it. Trinity Chat doesn't send the password
to the person, so pass it on to them together with the user ID.

Open a person to see when they joined, when they were last seen and which devices they are signed
in on, as far as the server says. **Rooms** lists the rooms they are in; choose one to open its
page. Trinity Chat asks before each of these changes:

- **Suspend or lock them.** A suspended person can still read messages but not send any. A locked
  person can't use their account at all, though their devices stay signed in and work again once
  you unlock it. You can turn both off again.
- **Sign out their devices.** Choose one device, or **Sign out all devices**. A device that is
  signed out loses its keys, so without a key backup the person may no longer be able to read
  their older encrypted messages.
- **Reset their password.** Type a new password and pass it on to the person, because Trinity Chat
  doesn't send it to them. **Sign out all their devices** is on to begin with, and what is said
  above about encrypted messages applies. Turn it off to leave their devices signed in.
- **Remove their messages and files.** Choose messages, files or both, and type their user ID to go
  on. This can't be undone. Messages go from the rooms your server still lists for the person,
  including ones they left, up to their newest 10,000 in each, and so do their name and picture
  there. In a room that the server no longer lists for them, their messages stay, and Trinity Chat can't
  tell you so; that can be a room they left and removed from their list, or one that nobody from
  your server is in any more. Reactions stay, and so do stickers and polls in unencrypted rooms.
  Files are everything they uploaded, including their profile picture; other servers may keep
  copies. To stop them from posting more in the meantime, lock them rather than suspend them: some
  servers can't remove messages while someone is suspended. If they are suspended already, lock them
  and lift the suspension first. Your server carries on with the messages if you leave the page or
  close Trinity Chat. When you open the page again, it says when the last removal ended and whether any
  messages couldn't be removed, as long as your server still knows: Synapse forgets it after about
  a week, and older servers don't keep it at all. Keep Trinity Chat open until the files are deleted.
  Some servers can't remove messages from rooms the person has left, so remove them before you
  deactivate the account.
- **Deactivate their account.** This signs them out and removes them from all rooms. You can
  reactivate the account later, but its rooms and devices don't come back. To go on, you type their
  user ID. What they wrote stays in the rooms unless you remove it first. If they are the only admin
  of a room, make somebody else an admin first (see **Room admins** below), because afterwards your
  server can't.
- **Reactivate their account.** This is on the page of a deactivated person. Type a new password and
  pass it on to them, so that they can sign in again. They aren't put back into their rooms, and may
  not be able to read their older encrypted messages. Some servers also forget their display name.
  If they were locked or suspended before, they still are, until you turn that off.

Your own account has none of these actions here, so you can't lock yourself out. Manage it in
Trinity Chat's settings. It still has the **Rooms** row if you are in any room. A deactivated account
doesn't have that row, and its only actions are **Reactivate account** and **Remove messages and
files**.

**Rooms** lists the rooms your server knows, also those you aren't in, with how many members each
has and whether it is encrypted. To find one, search by its name, its main address, starting with
`#`, or its room ID. A name or an address can be typed in part; a room ID has to be complete.

Open a room to see who can join it, whether it is encrypted and who created it. **Members** lists
everyone in it; choose someone from your server to open their page in **Users**.

**Room admins** lists the room's admins, also those on other servers. One who isn't in the room, for
example because they left or haven't accepted the invitation yet, is marked **Not in the room**. As
on **Members**, you can open someone from your server. To make someone an admin, choose **Add
admin** and then the person. You can choose among the people from your server who are in the room
and aren't admins yet. Trinity Chat asks first. The room shows the change as done by an admin who is
already in it, and that person stays an admin. You can't undo it here, because admins can't remove
each other. It only works while an admin from your server is still in the room and isn't suspended.
If none is left in the room, or the admins are all on other servers, the page says so and has no
**Add admin** button. If the admin is suspended, Trinity Chat tells you to lift the suspension and try
again.

**Room details** has the room ID and the room version. You don't see the room's messages here.
Trinity Chat asks before each of these changes:

- **Block the room.** With **Blocked** on, nobody on your server can join the room. People who are
  already in it stay in it. You can turn it off again. The switch is missing when the server doesn't
  say whether the room is blocked.
- **Delete the room.** **Delete room** removes everyone on your server from the room, and deletes
  the server's copy of it. The reports about its messages no longer appear in **Reports**. **This
  can't be undone.** To go on, you type the room's name or its ID. **Block it from being joined
  again** is on to begin with. Decide before you delete: once the room is gone, Trinity Chat can't turn
  the block off again. People on other servers keep the room and what was written in it.

A deletion runs on the server, so it carries on if you leave the page. While the page is open it
shows "Deleting…" and then "Room deleted", and says so if some members could not be removed.
Trinity Chat doesn't tell you the result once you have left. Open the room's page again to check: if it
was deleted, the page says "This room isn't on the server."

Sometimes Trinity Chat can't be sure. If the server didn't answer clearly, the page says "It isn't
certain whether the deletion started"; open the room again in a few minutes before you try once
more. "The server is no longer reporting on this deletion" means that it started, but Trinity Chat can't
say how it ended; open the room again later to see whether it is gone. If the room was already being
deleted, Trinity Chat follows that deletion if it is still running, and tells you that your choice about
blocking the room may not have been applied.

People aren't told why a room is gone. Some servers don't even tell every app that it is, above all
one that was closed or offline at the time. Such an app still lists the room, but nothing can be sent
there. In Trinity Chat, removing the account from the device and signing in again clears it; turn on key
backup first, so that older encrypted messages stay readable.

On a Tuwunel server, don't delete the server's own admin room: being in that room is what makes
someone an admin, so you would lose access to this area.

**Sign-up codes** lets people create their own account on a server that asks for a code when they
sign up. Anyone who has a code can use it: they choose your server, pick a username and a password,
and enter the code when asked. Trinity Chat's sign-up page calls it the registration token. Each code in
the list shows how many accounts were created with it and until when it works.

**New code**, beside the heading, asks for two things: how many accounts the code is for (1, 5, 10,
25, 100 or no limit), and how long it works (1 day, 7 days, 30 days or no end). Your server makes up
the code itself. Trinity Chat then shows it, so that you can pass it on.

Choose a code in the list to open it:

- **Copy code** copies it, so that you can paste it into a message.
- **Delete code** stops it from working, after asking you. Accounts that were already created with it
  stay. A code that is set in the server's configuration file can only be removed there. Trinity Chat then
  says that your server doesn't allow deleting it.
- **Revoke code** is there instead of **Delete code** on a server that uses MAS, because MAS can't
  delete codes. It stops the code from working too, after asking you. The code stays in the list,
  marked **Revoked**, and Trinity Chat can't make it work again.

Codes that no longer work are marked **Used up**, **Expired** or **Revoked**. Some servers remove them from the
list instead. A Tuwunel server doesn't count how often the code from its configuration file was used,
so that one always says "Not used yet".

Codes do nothing while sign-up is turned off on your server, or while anyone can sign up without one.
Trinity Chat says so above the list. On a server that uses MAS, Trinity Chat can't always tell, because MAS
doesn't report every setting that asks for a code, such as the one for people who sign up through
another service. The note above the list then says only what is known. A code works whenever your
server asks for one. You can still create accounts yourself under **Users**.

## Get help {#get-help}

Report problems on [GitHub Issues](https://github.com/quwisky/trinity-matrix-client/issues).

## Server requirements {#server-requirements}

From version 0.3, signing in through your server's own sign-in page (OAuth 2.0,
also called next-generation authentication) needs Synapse 1.138 or newer when the
server uses Matrix Authentication Service (MAS). Tuwunel 1.6 or newer and
Continuwuity 26.6 or newer provide OAuth 2.0 sign-in themselves; older releases do
not. On an older Synapse with MAS, Trinity Chat cannot offer that sign-in page, and an
account that is already signed in stops connecting the next time its access token
expires. Trinity Chat keeps the account and its encryption keys on the device. Before you
update, turn on key backup, or ask your server's admin to upgrade Synapse first. If an
account has already stopped connecting, save your message keys to a file (Settings ›
Security), then remove the account and sign in again.

Calls need a server set up for MatrixRTC: delayed events (MSC4140), a LiveKit server, and the `lk-jwt-service`
token service, advertised as `org.matrix.msc4143.rtc_foci` in the server's
`/.well-known/matrix/client`. Element's
[Element Call self-hosting guide](https://github.com/element-hq/element-call/blob/main/docs/self_hosting.md)
describes the setup.

Sending a message later needs delayed events (MSC4140) on your server. On Synapse an admin
turns them on by setting `max_event_delay_duration`, which is also the furthest ahead a
message can be scheduled. Tuwunel 2.0 or newer has them on and lets a message wait up to a
day, unless an admin changes `max_delay_s`.

## If your server ends a session {#session-ended}

If your server stops accepting an account's session, for example because sessions on it
expire, Trinity Chat keeps the account and its encryption keys on this device and shows the
sign-in page with the message "Sign in again to reconnect this account". Sign in again to
carry on. Without a connection the page can't tell how to sign in: it tries again when the
connection returns, or choose **Try again**. You can also remove the account from that page. If another account is signed in,
you stay in your rooms instead, and the account menu lists this account as signed out, with
**Sign in** beside it.

An account that doesn't use your server's own sign-in page (OAuth 2.0) is different in one
case: if your server says its session was ended and its device removed, Trinity Chat removes the
account, its keys, its drafts and its messages waiting to send from this device. Turn on key
backup so you can read older encrypted messages after you sign in again.

If an OAuth 2.0 session was ended for good, for example because you signed out on another device or
an admin ended it, your server has deleted this device. After you sign in, Trinity Chat asks you
to sign in once more, with the message "Sign in again to reconnect this account. This device
will need to be verified again. Messages that aren't in key backup won't be readable on this
device afterwards." Your provider may ask for your consent again. That sign-in
makes a new device and clears the old one's keys from this device, so you can read older
encrypted messages only with key backup or another signed-in device. Until you finish it,
nothing is cleared.

If your server can't be reached when you remove an account, Trinity Chat still deletes the
account from this device and says that the device may still be signed in on the server.
Select **Try again** on that message once you're back online. The message is gone after you
close Trinity Chat; then sign this device out from another device, or on your server's account page.
