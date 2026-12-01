# Upgrading Mboux

## The short version

```sh
docker compose run --rm backup create      # a backup first, always
git fetch --tags && git checkout v2.1.0    # the version you're moving to
docker compose pull                        # its images (or: docker compose build)
docker compose up -d
```

Then read that version's part of [CHANGELOG.md](CHANGELOG.md). A new **major** version (3.0.0 after 2.x) lists
anything you need to do. Minor and patch versions need nothing more.

## What happens by itself

- **Databases.** Mboux's database (`mboux.db`) and the mail directory (`directory.db`) each have a version number.
  At start, Mboux runs the upgrades a database hasn't had yet, in order. Each one runs in a transaction: if one
  fails, it is undone completely, Mboux stops and says why, and the database stays as the previous version left it.
  Before the first change, a copy of the database is saved next to it as `mboux.db.before-vN.bak` (and
  `directory.db.before-vN.bak`). The two newest copies are kept.
- **Search indexes.** Mboux builds its search index the first time it starts with a version that has one. Dovecot
  indexes mail it hasn't indexed yet in the background each time it starts.
- **Mail and settings** are kept as they are. Mail apps keep working, and nobody needs to sign in again.

`docker compose exec mboux npm run mail -- version` shows the version you run and each database's version.

## Going back

An older version won't open a database that a newer one has upgraded: it says so and stops, rather than guess.
To go back:

```sh
docker compose stop
docker compose run --rm backup restore mboux-backup-2.0.0-….tar.gz   # the backup made before upgrading
git checkout v2.0.0 && docker compose pull && docker compose up -d
```

Mail that arrived after that backup was made isn't in it. To keep that mail, use the `.before-vN.bak` copies
instead: put them back in place of `mboux.db` and `directory.db`. Do this with Mboux stopped, and delete
`mboux.db-wal` and `mboux.db-shm` as well. The mail itself is never changed by an upgrade.

## Choosing which images to run

`compose.yaml` runs the images of the version you checked out: `ghcr.io/phravins/mboux:<version>`,
`…/mboux-postfix:<version>`, and so on. To run a different version, or images you published yourself, set these
in `.env`:

| Variable | Default | |
|---|---|---|
| `MBOUX_VERSION` | the checked-out version | The image tag: `2.1.0`, `2.1` (the newest 2.1.x) or `latest` |
| `MBOUX_IMAGES` | `ghcr.io/phravins` | Where the images come from |

To build them yourself rather than pull them, run `docker compose up -d --build`.

## Making a release (for maintainers)

```sh
npm run release -- 2.1.0     # sets the version everywhere, and dates the CHANGELOG's "Unreleased" section
git commit -am "Release 2.1.0"
git tag v2.1.0 && git push origin HEAD v2.1.0
```

The [Release workflow](.github/workflows/release.yml) then does three things:
1. It runs every test.
2. It builds the seven images for amd64 and arm64, and publishes them to GitHub Packages tagged `2.1.0`, `2.1`
   and `latest`.
3. It makes the GitHub release, with that version's CHANGELOG section as its notes.

The first time, open each package's settings on GitHub (your profile → Packages) and make it **public**, so anyone
can pull it without signing in.
