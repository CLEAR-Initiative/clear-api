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
const neighbourDistrict = `snap-neighbour-district-${suffix}`;
const stripCountry = `snap-country-strip-${suffix}`;
const seeded = [declaredCountry, neighbour, neighbourDistrict, state, district, stripCountry];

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
/** Just inside the 500 m cutoff, which must still move. */
const JUST_INSIDE_CUTOFF_LNG = metersEastOfBorder(450);
/** Just outside the 500 m cutoff, which must not move. */
const JUST_OUTSIDE_CUTOFF_LNG = metersEastOfBorder(550);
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
    // The neighbour, east of the shared meridian. Its district deliberately
    // crosses the meridian, the way two boundary sets overlap in real data, so
    // it contains coordinates that belong to the declared country.
    await insertArea(neighbour, 0, null, [], "POLYGON((1 0, 2 0, 2 1, 1 1, 1 0))");
    await insertArea(neighbourDistrict, 2, neighbour, [neighbour],
      "POLYGON((0.99 0, 1.5 0, 1.5 1, 0.99 1, 0.99 0))");
    // A country of two parts: a strip about 200 m wide, and a mainland 111 km
    // east of it. The inset deletes the strip and keeps the mainland.
    await insertArea(stripCountry, 0, null, [],
      "MULTIPOLYGON(((0 2, 0.0018 2, 0.0018 2.02, 0 2.02, 0 2)),((1 2, 1.5 2, 1.5 2.5, 1 2.5, 1 2)))");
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

  it("moves a point 450 m out, just inside the cutoff", async () => {
    const snapped = await snapIntoDeclaredCountry(
      prisma, LAT, JUST_INSIDE_CUTOFF_LNG, declaredCountry,
    );
    expect(snapped).not.toBeNull();
    expect(snapped!.movedMeters).toBeGreaterThan(600);
    expect(snapped!.movedMeters).toBeLessThan(700);
  });

  it("leaves a point 550 m out, just outside the cutoff", async () => {
    expect(
      await snapIntoDeclaredCountry(prisma, LAT, JUST_OUTSIDE_CUTOFF_LNG, declaredCountry),
    ).toBeNull();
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

  it("does not move a point onto a far part of the country when the near part is too narrow", async () => {
    const nearTheStrip = 0.0018 + 43 / METERS_PER_DEGREE_LNG;

    const snapped = await snapIntoDeclaredCountry(prisma, 2.01, nearTheStrip, stripCountry);

    expect(snapped).toBeNull();
  });

  it("parents a moved point inside the declared country, not the neighbour's district", async () => {
    const point = await createPointLocation(
      prisma, LAT, JUST_OUTSIDE_LNG, undefined, declaredCountry,
    );
    createdPoints.push(point.id);

    const [row] = await prisma.$queryRaw<{ parent_id: string; ancestor_ids: string[] }[]>`
      SELECT "parent_id", "ancestor_ids" FROM "locations" WHERE id = ${point.id}
    `;
    expect(row!.parent_id).toBe(district);
    expect(row!.ancestor_ids).not.toContain(neighbour);
    expect(row!.ancestor_ids).not.toContain(neighbourDistrict);
  });

  it("parents the point into the neighbour when no declared country is sent", async () => {
    const point = await createPointLocation(prisma, LAT, JUST_OUTSIDE_LNG);
    createdPoints.push(point.id);

    const [row] = await prisma.$queryRaw<{ parent_id: string; ancestor_ids: string[] }[]>`
      SELECT "parent_id", "ancestor_ids" FROM "locations" WHERE id = ${point.id}
    `;
    // The deepest containing polygon wins, and the neighbour's district
    // crosses the border, so it beats the neighbour's own country row. That is
    // the harm this ticket is about: the same coordinate with a declared
    // country lands in `district` instead, as the test above asserts.
    expect(row!.parent_id).toBe(neighbourDistrict);
    expect(row!.ancestor_ids).toContain(neighbour);
    expect(row!.ancestor_ids).not.toContain(declaredCountry);
  });
});
