#!/usr/bin/env python3
"""
torrent911.py — films / séries from Torrent911, downloaded with aria2.

Torrent911 is a site of OxTorrent's family (same torrent pages: Catégories, Poids du
fichier, Seeders, the magnet, the release name): oxtorrent.py is its engine, given
this site's name, address and ids by use_site().

    python3 torrent911.py                      menu (search, choose, download)
    python3 torrent911.py --json --search Q    JSON Lines for Nexus
    python3 torrent911.py --json --details torrent911:film:122660-dune-prophecy-s01e06-final-multi-hdtv-1080p-2024
    python3 torrent911.py --json --download torrent911:film:<n>-<name> --dest /media/films

The address: www.torrent911.app (December 2026); a redirect to a new domain is followed,
the one that answers with Torrent911's pages is kept a day in data/torrent911.json,
TORRENT911_URL forces one.
Its search lists cards (/recherche/<q>, then /recherche/<q>/2…) with the work's title and
« FILMS » / « SERIES », but no size nor seeds: the pages of the cards that match the search
are read, a few at a time (oxtorrent.DETAIL_LIMIT at most). Pages are /torrent/<n>/<name>
(/torrent/<n> alone: 404), so ids keep the name: torrent911:<kind>:<n>-<name>.
Files go where oxtorrent.py puts them (films <dest>/<Titre (Année)>/, séries <dest>/<Titre>/).
"""

import nexus_cli

JSON_MODE = nexus_cli.early_json()

import oxtorrent as engine

SITE = {"source": "torrent911", "name": "Torrent911", "sites": ["https://www.torrent911.app"]}


if __name__ == "__main__":
    engine.use_site(**SITE)
    engine.run(JSON_MODE)
