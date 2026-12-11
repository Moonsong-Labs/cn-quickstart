#!/usr/bin/env bash
# Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: 0BSD

# Installs dpm 3.7.3 under RUNNER_TEMP and exports DPM_HOME, DPM_SDK_VERSION
# and PATH for the rest of the job. The install does not outlive the job.
#
# On Linux it runs the standard installer
# (https://get.digitalasset.com/install/install.sh), which does not verify what
# it downloads. TEMPDIR makes it keep the SDK tarball, and this script checks
# its SHA-256 before exporting anything.
#
# On Windows it runs in Git Bash, which the standard installer rejects. It
# downloads the SDK archive, checks its SHA-256, then bootstraps it as the
# manual Windows install in the dpm docs does.
#
# A mismatch fails the job before any later step can use the install.

set -euo pipefail

# SDK release this job installs. The Daml packages pin the same sdk-version.
version='3.7.3'

# SHA-256 of dpm-${version}-linux-amd64.tar.gz and dpm-${version}-windows-amd64.zip.
# IMPORTANT: Keep the Linux hash in lockstep with nix/dpm.nix's x86_64-linux hash.
# Bump all of them together when changing 'version'.
expected_linux_sha256='73bd3d5e1ad656a2cd89b7c4e122495fd68acd5b84db4a91c5aefb9a2ddeb2e2'
expected_windows_sha256='e9502e29b8edf2879109e507cbb37fecbd38a503a8e21a4bbf4816835ecce6bf'

# Git Bash tools take POSIX paths. dpm.exe, and the steps after this one, take Windows paths.
if [ "${RUNNER_OS}" = Windows ]; then
  temp_dir="$(cygpath -u "${RUNNER_TEMP}")"
else
  temp_dir="${RUNNER_TEMP}"
fi

# Where bootstrap installs the SDK. On a runner, RUNNER_TEMP is emptied when the job ends.
dest="${temp_dir}/dpm"

# Scratch directory for the download and the extracted SDK. Removed at the end.
work="$(mktemp -d "${temp_dir}/dpm-install.XXXXXX")"

install_linux() {
  # Installer script, saved first so a truncated download is never run.
  local installer="${work}/install.sh"

  # Directory the installer downloads and extracts into. It keeps the tarball because TEMPDIR is set.
  local installer_tmp="${work}/installer"

  curl -fsSL -o "${installer}" https://get.digitalasset.com/install/install.sh
  TEMPDIR="${installer_tmp}" DPM_HOME="${dest}" TERM="${TERM:-dumb}" sh "${installer}" "${version}"

  echo "${expected_linux_sha256}  ${installer_tmp}/dpm-${version}-linux-amd64.tar.gz" | sha256sum -c -

  home="${dest}"
  bin_dir="${dest}/bin"
}

install_windows() {
  local archive="${work}/dpm-${version}-windows-amd64.zip"

  curl -fsSL -o "${archive}" "https://get.digitalasset.com/install/dpm-sdk/dpm-${version}-windows-amd64.zip"
  echo "${expected_windows_sha256}  ${archive}" | sha256sum -c -

  # Git for Windows has no unzip. The tar.exe in System32 is bsdtar, which reads zip archives.
  "$(cygpath -u "${SYSTEMROOT}")/System32/tar.exe" -xf "$(cygpath -w "${archive}")" -C "$(cygpath -w "${work}")"

  home="$(cygpath -w "${dest}")"
  bin_dir="$(cygpath -w "${dest}/bin")"
  DPM_HOME="${home}" "${work}/windows-amd64/bin/dpm.exe" bootstrap "$(cygpath -w "${work}/windows-amd64")"
  DPM_HOME="${home}" "${dest}/bin/dpm.exe" version
}

case "${RUNNER_OS}" in
  Linux) install_linux ;;
  Windows) install_windows ;;
  *)
    echo "::error::install-dpm supports Linux and Windows runners, not ${RUNNER_OS}"
    exit 1
    ;;
esac

rm -rf "${work}"

echo "${bin_dir}" >> "${GITHUB_PATH}"
{
  echo "DPM_HOME=${home}"
  echo "DPM_SDK_VERSION=${version}"
} >> "${GITHUB_ENV}"
