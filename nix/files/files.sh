#!/usr/bin/env bash
# Copy or seed Factory's managed files into the repository at the current
# directory, or check that each copy matches its source in the working tree
# and in the index. Nix passes every entry as a NAME MODE SOURCE triple.
# Usage: files.sh write|check [NAME MODE SOURCE]...
set -euo pipefail

fail() {
    echo "$1" >&2
    exit 1
}

action=${1-}
[[ $action == write || $action == check ]] || fail "Expected write or check"
shift
(($# % 3 == 0)) || fail "Expected NAME MODE SOURCE triples"
root=$PWD
temporary=""
trap '[[ -z $temporary ]] || rm -rf -- "$temporary"' EXIT

# A managed path is relative and normalized: no empty, . or .. parts.
valid_name() {
    local part
    local -a parts
    [[ -n $1 && $1 != /* && $1 != *$'\n'* ]] || return 1
    IFS=/ read -ra parts <<<"$1"
    [[ $1 != */ ]] || return 1
    for part in "${parts[@]}"; do
        [[ -n $part && $part != . && $part != .. ]] || return 1
    done
}

# Executable regular files under path, relative to it, one per line.
executables() {
    find -L "$1" ! -type d -perm -u+x -printf '/%P\n' | LC_ALL=C sort
}

# Whether target holds exactly source's files, bytes and executable bits,
# with no symlinks.
matches() {
    local source=$1 target=$2
    [[ -e $target && -z $(find "$target" -type l -print -quit) ]] || return 1
    if [[ -d $source ]]; then
        [[ -d $target ]] || return 1
    else
        [[ -f $source && -f $target ]] || return 1
    fi
    diff -rq -- "$source" "$target" >/dev/null 2>&1 &&
        [[ $(executables "$source") == "$(executables "$target")" ]]
}

# Whether the index differs from source: other files, bytes or modes. Each
# entry of index is git ls-files -s output, "MODE OBJECT STAGE<tab>PATH".
indexed_drift() {
    local name=$1 source=$2 file entry object staged path
    shift 2
    local -a index=("$@") expected=()
    if [[ -d $source ]]; then
        while IFS= read -rd '' file; do
            expected+=("$name/${file#./}")
        done < <(cd "$source" && find -L . ! -type d -print0 | LC_ALL=C sort -z)
    else
        expected=("$name")
    fi
    ((${#expected[@]} == ${#index[@]})) || return 0
    for file in "${!expected[@]}"; do
        entry=${index[file]}
        [[ ${entry#*$'\t'} == "${expected[file]}" ]] || return 0
        read -r staged object _ <<<"${entry%%$'\t'*}"
        path=$source${expected[file]#"$name"}
        [[ $(git hash-object --no-filters -- "$path") == "$object" ]] || return 0
        if [[ -x $path ]]; then [[ $staged == 100755 ]] || return 0; else [[ $staged == 100644 ]] || return 0; fi
    done
    return 1
}

# Create each missing parent directory, refusing any parent that is not one.
ensure_parents() {
    local directory=$root part
    local -a parts
    IFS=/ read -ra parts <<<"$1"
    unset 'parts[-1]'
    for part in "${parts[@]}"; do
        directory+=/$part
        if [[ -L $directory || (-e $directory && ! -d $directory) ]]; then
            fail "Refusing non-directory parent: $directory"
        fi
        [[ -e $directory ]] || mkdir -- "$directory"
    done
}

# Replace target with a writable copy of source, staged beside it.
copy() {
    local source=$1 target=$2 name=$3
    ensure_parents "$name"
    if [[ -e $target ]] && { [[ -d $source && ! -d $target ]] || [[ ! -d $source && -d $target ]]; }; then
        fail "Refusing to change file type: $target"
    fi
    temporary=$(mktemp -d -- "$(dirname -- "$target")/.$(basename -- "$target").XXXXXX")
    cp -RL -- "$source" "$temporary/copy"
    chmod -R u+w -- "$temporary/copy"
    if [[ -d $target ]]; then rm -rf -- "$target"; fi
    mv -T -- "$temporary/copy" "$target"
    rm -rf -- "$temporary"
    temporary=""
}

if [[ $action == check ]]; then
    git rev-parse --is-inside-work-tree >/dev/null
fi
drift=()
untracked=()
while (($#)); do
    name=$1 mode=$2 source=$3
    shift 3
    valid_name "$name" || fail "Invalid managed path: $name"
    if [[ $source != /* || ($mode != seed && $mode != copy) ]]; then
        fail "Invalid file entry: $name"
    fi
    [[ -e $source ]] || fail "Missing source for $name: $source"
    target=$root/$name
    if [[ -L $target ]]; then fail "Refusing symlink: $target"; fi
    if [[ $action == check ]]; then
        mapfile -d '' index < <(git ls-files -s -z -- ":(literal)$name")
        if ((${#index[@]} == 0)); then untracked+=("$name"); fi
        if [[ $mode == copy ]] && { ! matches "$source" "$target" || indexed_drift "$name" "$source" "${index[@]}"; }; then
            drift+=("$name")
        fi
    elif [[ $mode == copy ]]; then
        matches "$source" "$target" || copy "$source" "$target" "$name"
    elif [[ ! -e $target ]]; then
        copy "$source" "$target" "$name"
    fi
done
if ((${#untracked[@]})); then
    printf -v list '%s, ' "${untracked[@]}"
    fail "Managed files are not checked in: ${list%, }"
fi
if ((${#drift[@]})); then
    printf -v list '%s, ' "${drift[@]}"
    fail "Copied files differ from fresh copies: ${list%, }"
fi
