/**
 * In-memory Jellyfin for tests, behind a fake axios. It behaves like the real
 * /Items endpoint when called with an API key (checked against the source of
 * 10.10.7 and 10.11.0):
 *   - unknown query parameters (e.g. AnyProviderIdEquals) are silently ignored
 *   - MinDateLastSaved returns nothing (10.10 binds the wrong SQL parameter),
 *     MinDateLastSavedForUser works
 *   - ProviderIds, OriginalTitle, DateCreated are only returned when requested
 *   - an unknown ParentId and GET /Items/{id} without a user are errors
 */
export function createFakeJellyfin() {
  const jf = {
    items: [],
    libraries: [],
    requests: [],
    tmdb: {}, // "tv/123" → details
    failure: null, // () => Error, for every Jellyfin request
    delayMs: 0,

    add(item) {
      const now = new Date().toISOString();
      const full = { ProviderIds: {}, DateCreated: now, DateLastSaved: now, ...item };
      jf.items.push(full);
      return full;
    },
    update(id, changes) {
      Object.assign(jf.items.find((i) => i.Id === id), changes, { DateLastSaved: new Date().toISOString() });
    },
    remove(id) {
      jf.items = jf.items.filter((i) => i.Id !== id);
    },
    addSeries(id, name, year, providerIds, seasons = [], extra = {}) {
      jf.add({ Id: id, Type: "Series", Name: name, ProductionYear: year, ProviderIds: providerIds, ...extra });
      seasons.forEach((n) => jf.addSeason(id, n));
    },
    addSeason(seriesId, number, { episodes = 1 } = {}) {
      jf.add({ Id: `${seriesId}-s${number}`, Type: "Season", Name: `Season ${number}`, IndexNumber: number, SeriesId: seriesId });
      for (let e = 1; e <= Math.max(episodes, 1); e++) {
        jf.add({
          Id: `${seriesId}-s${number}e${e}`, Type: "Episode", Name: `Episode ${e}`, IndexNumber: e, ParentIndexNumber: number, SeriesId: seriesId,
          LocationType: episodes === 0 ? "Virtual" : "FileSystem",
        });
      }
    },
    /** Requests that load all movies and series instead of only the changed ones. */
    fullLoads: () => jf.requests.filter((r) => r.path === "/Items" && r.params.includeitemtypes === "Movie,Series" && !r.params.mindatelastsavedforuser && !Number(r.params.startindex)),
  };

  const httpError = (status, headers = {}) => Object.assign(new Error(`status ${status}`), { response: { status, headers } });
  jf.httpError = httpError;

  function queryItems(p) {
    let items = jf.items;
    if (p.ids) items = items.filter((i) => p.ids.split(",").includes(i.Id));
    if (p.parentid) {
      if (!jf.items.some((i) => i.Id === p.parentid)) throw httpError(400);
      items = items.filter((i) => i.SeriesId === p.parentid);
    }
    if (p.includeitemtypes) items = items.filter((i) => p.includeitemtypes.split(",").includes(i.Type));
    if (p.parentindexnumber != null) items = items.filter((i) => i.ParentIndexNumber === Number(p.parentindexnumber));
    if (p.excludelocationtypes === "Virtual") items = items.filter((i) => i.LocationType !== "Virtual");
    if (p.searchterm) {
      const term = p.searchterm.toLowerCase();
      items = items.filter((i) => [i.Name, i.OriginalTitle].some((n) => n?.toLowerCase().includes(term)));
    }
    if (p.mindatelastsaved) items = [];
    if (p.mindatelastsavedforuser) items = items.filter((i) => Date.parse(i.DateLastSaved) >= Date.parse(p.mindatelastsavedforuser));
    items = [...items].sort((a, b) => a.DateCreated.localeCompare(b.DateCreated));
    if (p.sortorder === "Descending") items.reverse();

    const start = Number(p.startindex) || 0;
    const fields = (p.fields || "").split(",");
    return {
      Items: items.slice(start, p.limit ? start + Number(p.limit) : undefined).map((item) => {
        const dto = { ...item };
        delete dto.DateLastSaved; // never part of the response
        for (const field of ["ProviderIds", "OriginalTitle", "DateCreated", "Path"]) if (!fields.includes(field)) delete dto[field];
        return dto;
      }),
      TotalRecordCount: items.length,
    };
  }

  function respond(path, p) {
    if (path === "/Items") return queryItems(p);
    if (path === "/Library/VirtualFolders") return jf.libraries;
    const ancestors = path.match(/^\/Items\/([^/]+)\/Ancestors$/);
    if (ancestors) {
      const item = jf.items.find((i) => i.Id === ancestors[1]);
      if (!item) throw httpError(404);
      return [{ Id: item.LibraryId, Type: "CollectionFolder" }];
    }
    throw httpError(400);
  }

  const request = (method) => async (url, a, b) => {
    const { hostname, pathname } = new URL(url);
    const config = (method === "GET" ? a : b) || {};
    if (hostname === "api.themoviedb.org") {
      const details = jf.tmdb[pathname.replace("/3/", "")];
      if (!details) throw httpError(404);
      return { data: details };
    }
    const params = Object.fromEntries(Object.entries(config.params || {}).map(([k, v]) => [k.toLowerCase(), v]));
    jf.requests.push({ method, path: pathname, params });
    if (jf.delayMs) await new Promise((r) => setTimeout(r, jf.delayMs));
    if (jf.failure) throw jf.failure();
    return { data: respond(pathname, params), headers: { date: new Date().toUTCString() } };
  };
  jf.axios = { get: request("GET"), post: request("POST"), put: request("PUT"), patch: request("PATCH"), delete: request("DELETE") };
  return jf;
}
