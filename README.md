# Ready, Aim, Fire

[![CI](https://github.com/twjohnwu/ready-aim-fire/actions/workflows/pages.yml/badge.svg)](https://github.com/twjohnwu/ready-aim-fire/actions/workflows/pages.yml) [![Version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Ftwjohnwu.github.io%2Fready-aim-fire%2Fversion.json&query=%24.version&label=version)](https://twjohnwu.github.io/ready-aim-fire/) [![Licence: GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue)](LICENSE) [![Node](https://img.shields.io/badge/node-24%20%7C%2026-brightgreen)](package.json)

A turn-based 3D voxel artillery game for the browser. Siege engines, tanks and
odd shells on 18 destructible maps, against the computer or a friend phone to
phone. Installable as an app (PWA) and playable offline.

Play: https://twjohnwu.github.io/ready-aim-fire/

## Requirements

- Node.js 24 LTS or 26 LTS.
- Git 2.42 or newer is recommended for cloning. This is a SHA-256 repository,
  which needs a recent Git.

## Run it yourself

```bash
npm ci
npm run dev      # development server
npm test         # tests
npm run build    # production build in dist/
```

Add `?pvp=loopback` to the development server's address to try two-player mode
in one page.

If you host your own build, set `GITHUB_SERVER_URL` and `GITHUB_REPOSITORY`
when you build. The source link in the game then points at your repository.

## Two-player mode

Two phones connect directly to each other with WebRTC. Pairing contacts a public
STUN server (Cloudflare), so that each phone can learn its public address. There
is no relay server, so some networks cannot connect. Invitation links and reply
codes contain the device's network addresses. On Android, your
browser (for example Chrome) also needs the "Nearby devices" permission
(Settings > Apps > the browser > Permissions): without it the phones never
connect, and the game gets no error. Force stop that browser after allowing it.

When you host or join, the game asks for the camera. It is used to scan the other
phone's code, and browsers only share a phone's local network address with a
page that may use the camera, which is what lets two phones on the same Wi-Fi
find each other. No picture leaves the phone. Pairing still works if you refuse,
but it may then fail on the same Wi-Fi.

## Licence

Copyright (C) 2026 twjohnwu

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU General Public License in [LICENSE](LICENSE) for
more details.
