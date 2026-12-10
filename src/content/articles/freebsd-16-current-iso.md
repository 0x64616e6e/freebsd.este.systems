---
title: 'Build a FreeBSD 16-CURRENT ISO installer from source'
description: 'Compile world and kernel from /usr/src, build the official release media, and export bootable ISO images to a directory you choose.'
label: 'Build guide'
kicker: 'FreeBSD / Release engineering'
number: '001'
level: 'Intermediate'
published: '2026-12-06'
updated: '2026-12-10'
readingTime: '12 min read'
author: 'Daniel Niculescu'
tags: ['FreeBSD', '16-CURRENT', 'Release build', 'ISO']
---

This guide turns a FreeBSD `main` source checkout into bootable installation media. You will build world and the `GENERIC` kernel, invoke the release toolchain already present in `/usr/src`, and copy the resulting images into a directory of your choice.

The examples build **native amd64 media** and place the final files in `$HOME/freebsd-iso/16-current`. Change that directory to suit your machine.

> **CURRENT is a development branch.** FreeBSD 16-CURRENT is not a stable release. Use it for testing and development, keep backups, and expect the source tree to change. This build creates installation media; it does **not** install CURRENT on the build host.

## What you will build

The full `release` target produces more than ISO files. The two ISO images are:

| Image | Purpose |
| --- | --- |
| `FreeBSD-16.0-CURRENT-amd64-disc1.iso` | Full installation image, including the base system for an offline install |
| `FreeBSD-16.0-CURRENT-amd64-bootonly.iso` | Smaller installer that downloads the base system during installation |

The output directory also contains two memory-stick images, a pkgbase repository archive, and SHA-256/SHA-512 checksum manifests. You can ignore the extra artifacts if you only need an ISO. Classic `.txz` distribution sets are built only when you set `NOPKGBASE`; this guide uses the default pkgbase media.

## Before you begin

You need:

- A FreeBSD build machine or VM with network access. These examples use the host's native **amd64** architecture.
- A FreeBSD source checkout at `/usr/src`, tracking the `main` branch.
- `git`, `pkg`, and the standard FreeBSD build tools. On a minimal system, run `doas pkg install -y git`.
- Root privileges. The examples use `doas`; replace it with `sudo`, or run the commands from a root shell.
- Plenty of free disk space and time. World, kernel, and release objects occupy many gigabytes, and a first build can take hours.

This workflow uses the source and build configuration on your machine, including relevant settings in `/etc/src.conf` and `/etc/make.conf`. It is not the isolated, clean-room release process used for official snapshots.

## 1. Confirm the source tree

Inspect the checkout before starting a long build:

```sh
git -C /usr/src status --short --branch
sh /usr/src/sys/conf/newvers.sh -v | grep -E '^(TYPE|REVISION|BRANCH)='
```

For a 16-CURRENT tree, the second command should include:

```text
TYPE="FreeBSD"
REVISION="16.0"
BRANCH="CURRENT"
```

If you intend to update an existing checkout, read `/usr/src/UPDATING` first, then fast-forward the tree:

```sh
git -C /usr/src pull --ff-only
```

Avoid mixing objects from different source revisions or build configurations. If the tree or configuration has changed substantially and you encounter stale-object errors, consult `build(7)` about cleaning the object tree before retrying.

## 2. Choose the ISO output directory

Set a shell variable to an **absolute path** and create the directory:

```sh
export ISO_DIR="$HOME/freebsd-iso/16-current"
mkdir -p "$ISO_DIR"
printf 'Install media will be copied to %s\n' "$ISO_DIR"
```

`ISO_DIR` is only a convenient shell variable. The release Makefile receives its value through `DESTDIR` later. Because the current shell expands `"$ISO_DIR"` before running `doas`, the path still points to your chosen directory.

`DESTDIR` controls where the **finished release media** is copied. It does not move the compiler's temporary object files; those normally live below `/usr/obj`. Keeping those two locations separate makes it safe to delete old exported images without discarding a completed build.

## 3. Build world and the kernel

The release tools need a completed world and kernel object tree. Build both from the same source checkout:

```sh
doas make -C /usr/src buildworld
doas make -C /usr/src buildkernel
```

These commands build the default `GENERIC` kernel for the host architecture. They do not install world or replace the running kernel.

For a faster build on an SMP machine, you can pass `-j"$(sysctl -n hw.ncpu)"` to `make`. Keep any custom options such as `KERNCONF`, `TARGET`, `TARGET_ARCH`, `SRCCONF`, or object-directory settings consistent across all build and release stages.

## 4. Build the release media

Invoke the release target. It creates the release object directory itself before building:

```sh
doas make -C /usr/src/release release
```

Older instructions often add `NOPORTS=1 NOSRC=1`. Those options only drop `ports.txz` and `src.txz` from the classic distribution sets, which a default pkgbase build does not create, so they change nothing here. They matter only together with `NOPKGBASE=1`. A `/usr/ports` checkout is not needed either way.

The `release` target builds the release distributions, `disc1.iso`, `bootonly.iso`, and the other media supported by the target architecture. At this stage, images are still in the release object directory, not in `ISO_DIR`.

> Use the full `release` target for this workflow. Running only `cdrom` creates ISO files, but the subsequent `install` target expects the complete set of release artifacts and will fail if those artifacts are absent.

## 5. Export the images to your directory

Copy the completed release into the directory selected in step 2:

```sh
doas make -C /usr/src/release install DESTDIR="$ISO_DIR"
```

List the result:

```sh
ls -lh "$ISO_DIR"
```

On amd64, you should see names like these:

```text
FreeBSD-16.0-CURRENT-amd64-bootonly.iso
FreeBSD-16.0-CURRENT-amd64-disc1.iso
FreeBSD-16.0-CURRENT-amd64-memstick.img
FreeBSD-16.0-CURRENT-amd64-mini-memstick.img
CHECKSUM.SHA256
CHECKSUM.SHA512
pkgbase/
```

`pkgbase/` holds `pkgbase-repo.tar`, the base system as packages, with its own checksum files.

The exact version string comes from the source tree. If you override `OSRELEASE`, or build another architecture, the filenames will differ.

## 6. Verify and boot the ISO

The install target writes checksum manifests alongside the images. Verify them with `sha256sum`, which reads a checksum file; plain `sha256 -c` instead expects a single hash string:

```sh
cd "$ISO_DIR"
sha256sum -c CHECKSUM.SHA256
(cd pkgbase && sha256sum -c CHECKSUM.SHA256)
```

Every listed file should report `OK`. Then boot `disc1.iso` in a disposable VM with at least 2 GB of memory. When the FreeBSD installer appears, the release media has booted successfully. You can enter the installer's shell and run `uname -a` to confirm that it reports `16.0-CURRENT`.

Use `bootonly.iso` when you deliberately want a network installation. Use `disc1.iso` when you want the base system available directly on the installation media.

## Troubleshooting

### The release build cannot find built world or kernel files

Run both `buildworld` and `buildkernel` again from `/usr/src`, then retry `make release`. Make sure all stages use the same object directory, architecture, kernel configuration, and build options. `make release` packages a previous build; it does not replace those two initial steps.

### `make install` reports a missing image or distribution file

Run the full command from step 4 and let it finish:

```sh
doas make -C /usr/src/release release
```

Then repeat step 5. Building only `cdrom` is insufficient for the full `install` target.

### The output goes somewhere unexpected

Pass an absolute path as `DESTDIR="$ISO_DIR"`, and check it before exporting:

```sh
printf '%s\n' "$ISO_DIR"
test -d "$ISO_DIR" && printf 'Output directory exists\n'
```

The variable is set only in the shell where you exported it. A new terminal or a fresh root shell needs the assignment again.

### You need a clean, official-style build instead

The direct Makefile workflow intentionally uses your existing `/usr/src` and host configuration. For an isolated build that checks out sources and works inside a clean chroot, use `/usr/src/release/release.sh` with a `release.conf` file. Its `CHROOTDIR` controls the build area, and final artifacts are placed below that directory in `R/`. That is a different workflow; `SRC_UPDATE_SKIP` in `release.sh` is not interchangeable with the release Makefile's `NOSRC` option.

## References

- [FreeBSD `release(7)` manual](https://man.freebsd.org/cgi/man.cgi?query=release&sektion=7&format=html) — release targets, `DESTDIR`, `NOSRC`, `NOPORTS`, and the clean release process.
- [FreeBSD `build(7)` manual](https://man.freebsd.org/cgi/man.cgi?query=build&sektion=7&format=html) — world, kernel, object directories, and build configuration.
- [Release Makefile in `freebsd-src`](https://github.com/freebsd/freebsd-src/blob/main/release/Makefile) — the current implementation behind the release and install targets.
- [`newvers.sh` on the `main` branch](https://github.com/freebsd/freebsd-src/blob/main/sys/conf/newvers.sh) — the source of the `16.0-CURRENT` version identifiers.
