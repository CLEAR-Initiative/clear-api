/**
 * A coordinate that falls just outside the country its source declared must be
 * moved inside it, so the L4 point's parent chain reads that country and not
 * the neighbour whose polygon claims the gap.
 *
 * ACLED placed an air strike at Adikong, in El Geneina, West Darfur, at
 * 13.4611, 22.2303. OSM and ACLED both call it Sudan; our own polygons put it
 * 43 m outside Sudan and inside Chad. The Signal was filed under Chad,
 * `recordUnresolvedPlaceName` refused the place name because the area was in
 * TCD while the call declared SD, and grouping found no admin-2 district and
 * made an isolated Event (clear #2236).
 *
 * Self-seeding: two adjacent square countries that share a meridian, the
 * declared one carrying a state and a district, all deleted in afterAll. So it
 * runs on an empty migrated database and in CI, unlike the seeded suite in
 * `geo-resolve.test.ts`.
 */

import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "../../src/lib/prisma.js";
import { createPointLocation, snapIntoDeclaredCountry } from "../../src/utils/geo-resolve.js";
import { describeIfDb } from "../helpers/db.js";

const suffix = Math.random().toString(36).slice(2, 10);
const declaredCountry = `snap-country-declared-${suffix}`;
const neighbour = `snap-country-neighbour-${suffix}`;
const state = `snap-state-${suffix}`;
const district = `snap-district-${suffix}`;
const seeded = [declaredCountry, neighbour, state, district];

/**
 * The shared border. West of it is the declared country, east of it the
 * neighbour. Near the equator one degree of longitude is about 111,320 m, so a
 * distance in metres converts to a longitude offset by dividing by that.
 */
const BORDER_LNG = 1;
const LAT = 0.5;
const METERS_PER_DEGREE_LNG = 111_320;
const metersEastOfBorder = (meters: number) => BORDER_LNG + meters / METERS_PER_DEGREE_LNG;

/** The 43 m of the Adikong case, which must be treated as boundary noise. */
const JUST_OUTSIDE_LNG = metersEastOfBorder(43);
/** Past the 500 m tolerance: a real cross-border event that must not move. */
const FAR_OUTSIDE_LNG = metersEastOfBorder(3900);
/** Well inside the declared country, where nothing should happen. */
const WELL_INSIDE_LNG = 0.5;

async function insertArea(
  id: string,
  level: number,
  parentId: string | null,
  ancestorIds: string[],
  wkt: string,
) {
  await prisma.$executeRaw`
    INSERT INTO "locations" ("id", "name", "level", "parent_id", "ancestor_ids", "geometry")
    VALUES (${id}, ${id}, ${level}, ${parentId}, ${ancestorIds}::text[], ST_GeomFromText(${wkt}, 4326))
  `;
}

/** The level-4 rows each `createPointLocation` call leaves behind. */
const createdPoints: string[] = [];

describeIfDb("createPointLocation — a point just outside its declared country", () => {
  beforeAll(async () => {
    // The declared country, its only state, and the district along the border.
    await insertArea(declaredCountry, 0, null, [], "POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))");
    await insertArea(state, 1, declaredCountry, [declaredCountry],
      "POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))");
    await insertArea(district, 2, state, [state, declaredCountry],
      "POLYGON((0.5 0, 1 0, 1 1, 0.5 1, 0.5 0))");
    // The neighbour, east of the shared meridian.
    await insertArea(neighbour, 0, null, [], "POLYGON((1 0, 2 0, 2 1, 1 1, 1 0))");
  });

  afterAll(async () => {
    if (createdPoints.length > 0) {
      await prisma.$executeRaw`DELETE FROM "locations" WHERE id = ANY(${createdPoints}::text[])`;
    }
    await prisma.$executeRaw`DELETE FROM "locations" WHERE id = ANY(${seeded}::text[])`;
    await prisma.$disconnect();
  });

  it("moves a point 43 m outside the declared country to just inside it", async () => {
    const snapped = await snapIntoDeclaredCountry(prisma, LAT, JUST_OUTSIDE_LNG, declaredCountry);

    expect(snapped).not.toBeNull();
    // 43 m back to the border plus the 200 m inset.
    expect(snapped!.movedMeters).toBeGreaterThan(200);
    expect(snapped!.movedMeters).toBeLessThan(300);
    expect(snapped!.lng).toBeLessThan(BORDER_LNG);

    const [inside] = await prisma.$queryRaw<{ contained: boolean }[]>`
      SELECT ST_Contains("geometry"::geometry,
                         ST_SetSRID(ST_MakePoint(${snapped!.lng}, ${snapped!.lat}), 4326)) AS contained
      FROM "locations" WHERE id = ${declaredCountry}
    `;
    expect(inside!.contained).toBe(true);
  });

  it("leaves a point already inside the declared country where it is", async () => {
    expect(await snapIntoDeclaredCountry(prisma, LAT, WELL_INSIDE_LNG, declaredCountry)).toBeNull();
  });

  it("leaves a point 3.9 km outside the declared country where it is", async () => {
    expect(await snapIntoDeclaredCountry(prisma, LAT, FAR_OUTSIDE_LNG, declaredCountry)).toBeNull();
  });

  it("leaves the point alone when the id is not an admin-0 row", async () => {
    expect(await snapIntoDeclaredCountry(prisma, LAT, JUST_OUTSIDE_LNG, district)).toBeNull();
  });

  it("leaves the point alone when the id is not a location at all", async () => {
    expect(await snapIntoDeclaredCountry(prisma, LAT, JUST_OUTSIDE_LNG, `missing-${suffix}`))
      .toBeNull();
  });

  it("parents the point to the declared country's district, not the neighbour", async () => {
    const point = await createPointLocation(
      prisma, LAT, JUST_OUTSIDE_LNG, undefined, declaredCountry,
    );
    createdPoints.push(point.id);

    const [row] = await prisma.$queryRaw<{ parent_id: string; ancestor_ids: string[] }[]>`
      SELECT "parent_id", "ancestor_ids" FROM "locations" WHERE id = ${point.id}
    `;
    expect(row!.parent_id).toBe(district);
    expect(row!.ancestor_ids).toEqual([district, state, declaredCountry]);
    expect(row!.ancestor_ids).not.toContain(neighbour);
  });

  it("stores the moved coordinate, not the one the source gave", async () => {
    const point = await createPointLocation(
      prisma, LAT, JUST_OUTSIDE_LNG, undefined, declaredCountry,
    );
    createdPoints.push(point.id);

    const [row] = await prisma.$queryRaw<{ lng: number }[]>`
      SELECT ST_X("geometry") AS lng FROM "locations" WHERE id = ${point.id}
    `;
    expect(row!.lng).toBeLessThan(BORDER_LNG);
  });

  it("parents the point to the neighbour when no declared country is sent", async () => {
    const point = await createPointLocation(prisma, LAT, JUST_OUTSIDE_LNG);
    createdPoints.push(point.id);

    const [row] = await prisma.$queryRaw<{ parent_id: string }[]>`
      SELECT "parent_id" FROM "locations" WHERE id = ${point.id}
    `;
    expect(row!.parent_id).toBe(neighbour);
  });
});
