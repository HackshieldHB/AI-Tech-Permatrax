import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { GisFiberGeometrySource, GisFiberWorkStatus, GisTowerStatus, GisTowerType, Prisma } from '@permatrack/db';
import type Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS_CLIENT } from '../redis/redis.provider';
import type {
  CalculateFtttDto,
  CreateFiberLinkDto,
  CreateGisTowerDto,
  DiscoverFtttDto,
  RecalculateFtttDto,
  SaveFtttDraftDto,
  UpsertGisTowerDto,
} from './fttt-gis.dto';
import {
  classifyRoadKind,
  connectRouteToTowers,
  estimateFtttRoute,
  haversineMeters,
  midpoint,
  presentFtttRoutes,
  routeCrossesWater,
  selectFtttRoutes,
  towerInsideArea,
  validateFtttArea,
  validatePlanningRates,
  type FtttPlanningRates,
  type LngLat,
  type RouteCandidate,
} from './fttt-gis.calc';
import { fetchFtttRouteCandidates, fetchWaterwaySegments } from './fttt-gis.routing';

const TOWER_STATUSES = new Set<string>(['EXISTING', 'ON_PROGRESS', 'PLANNING']);
const TOWER_TYPES = new Set<string>(['SST', 'MONOPOLE', 'MCV']);
const FIBER_STATUS = new Set<string>(['EXISTING', 'ON_PROGRESS', 'PLANNING']);
const FIBER_SOURCE = new Set<string>(['MANUAL', 'KMZ', 'ENGINE', 'USER_EDIT']);
const TOWER_SELECT = {
  id: true,
  name: true,
  code: true,
  latitude: true,
  longitude: true,
  status: true,
  towerType: true,
  notes: true,
  updatedAt: true,
} as const;

const EMPTY_DISCOVERY_NOTE =
  'Tidak ada tower atau fiber link terdaftar di area ini. Itu bukan konfirmasi bahwa tidak ada infrastruktur di lapangan.';

function parsePolygon(raw: number[][] | undefined): LngLat[] {
  if (!raw) return [];
  const ring: LngLat[] = [];
  for (const point of raw) {
    if (!Array.isArray(point) || point.length < 2) {
      throw new BadRequestException('Setiap titik polygon harus [longitude, latitude].');
    }
    const lng = Number(point[0]);
    const lat = Number(point[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) {
      throw new BadRequestException('Koordinat polygon tidak valid.');
    }
    ring.push([lng, lat]);
  }
  return ring;
}

@Injectable()
export class FtttGisService {
  private readonly logger = new Logger(FtttGisService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  listTowers() {
    return this.prisma.gisTower.findMany({
      orderBy: [{ name: 'asc' }],
      take: 500,
      select: TOWER_SELECT,
    });
  }

  async createTower(dto: CreateGisTowerDto, userId: string) {
    const code = await this.assertUniqueTowerCode(dto.code);
    return this.prisma.gisTower.create({
      data: {
        name: dto.name.trim(),
        code,
        latitude: dto.latitude,
        longitude: dto.longitude,
        status: (dto.status as GisTowerStatus | undefined) ?? GisTowerStatus.PLANNING,
        towerType: (dto.towerType as GisTowerType | undefined) ?? null,
        notes: dto.notes?.trim() || null,
        createdById: userId,
      },
      select: TOWER_SELECT,
    });
  }

  async updateTower(id: string, dto: UpsertGisTowerDto) {
    const existing = await this.prisma.gisTower.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Tower tidak ditemukan.');
    if (dto.status && !TOWER_STATUSES.has(dto.status)) {
      throw new BadRequestException('Status tower tidak dikenal.');
    }
    if (dto.towerType && !TOWER_TYPES.has(dto.towerType)) {
      throw new BadRequestException('Tipe tower tidak dikenal.');
    }
    const code = dto.code === undefined ? undefined : await this.assertUniqueTowerCode(dto.code, id);
    return this.prisma.gisTower.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        code,
        latitude: dto.latitude,
        longitude: dto.longitude,
        status: dto.status as GisTowerStatus | undefined,
        towerType: dto.towerType === undefined ? undefined : ((dto.towerType as GisTowerType | null) ?? null),
        notes: dto.notes === undefined ? undefined : dto.notes.trim() || null,
      },
      select: TOWER_SELECT,
    });
  }

  async deleteTower(id: string) {
    const existing = await this.prisma.gisTower.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Tower tidak ditemukan.');
    const links = await this.prisma.gisFiberLink.count({
      where: { OR: [{ startTowerId: id }, { endTowerId: id }] },
    });
    if (links > 0) {
      throw new ConflictException('Tower masih dipakai fiber link. Hapus fiber link itu terlebih dahulu.');
    }
    await this.prisma.gisTower.delete({ where: { id } });
    return { id };
  }

  async calculate(dto: CalculateFtttDto) {
    const destIds = [...new Set((dto.destTowerIds?.length ? dto.destTowerIds : [dto.destTowerId]).filter((id): id is string => Boolean(id)))];
    if (destIds.length === 0) {
      throw new BadRequestException('Pilih minimal satu destination tower.');
    }
    if (destIds.includes(dto.startTowerId)) {
      throw new BadRequestException('Starting tower dan destination tower harus berbeda.');
    }
    const ratesError = validatePlanningRates(dto.rates);
    if (ratesError) throw new BadRequestException(ratesError);

    const [start, destRows, towers] = await Promise.all([
      this.prisma.gisTower.findUnique({ where: { id: dto.startTowerId } }),
      this.prisma.gisTower.findMany({ where: { id: { in: destIds } } }),
      this.prisma.gisTower.findMany({ take: 500 }),
    ]);
    if (!start) throw new NotFoundException('Starting tower tidak ditemukan.');
    if (destRows.length !== destIds.length) throw new NotFoundException('Salah satu destination tower tidak ditemukan.');
    const destById = new Map(destRows.map((row) => [row.id, row]));
    const destinations = destIds.map((id) => destById.get(id)!);

    const polygon = dto.areaMethod === 'POLYGON' ? parsePolygon(dto.polygon) : [];
    const center: LngLat | undefined =
      dto.centerLon != null && dto.centerLat != null ? [dto.centerLon, dto.centerLat] : undefined;
    const startLl: LngLat = [start.longitude, start.latitude];
    for (const dest of destinations) {
      const areaError = validateFtttArea({
        areaMethod: dto.areaMethod,
        radiusMeters: dto.radiusMeters,
        center,
        polygon,
        start: startLl,
        dest: [dest.longitude, dest.latitude],
      });
      if (areaError) throw new BadRequestException(`${dest.name}: ${areaError}`);
    }

    const area = {
      areaMethod: dto.areaMethod,
      radiusMeters: dto.radiusMeters,
      center,
      polygon,
    };
    const destIdSet = new Set(destIds);
    const existingReferences = towers
      .filter((tower) => tower.id !== start.id && !destIdSet.has(tower.id))
      .filter((tower) => towerInsideArea([tower.longitude, tower.latitude], area))
      .map((tower) => ({
        id: tower.id,
        name: tower.name,
        code: tower.code,
        latitude: tower.latitude,
        longitude: tower.longitude,
        towerType: tower.towerType,
        distanceToStartM: Math.round(haversineMeters(startLl, [tower.longitude, tower.latitude])),
      }));

    const lngs = [startLl[0], ...destinations.map((dest) => dest.longitude)];
    const lats = [startLl[1], ...destinations.map((dest) => dest.latitude)];
    const water = await fetchWaterwaySegments(
      fetch,
      Math.min(...lngs) - 0.02,
      Math.min(...lats) - 0.02,
      Math.max(...lngs) + 0.02,
      Math.max(...lats) + 0.02,
    );

    const branches = [];
    for (const dest of destinations) {
      const destLl: LngLat = [dest.longitude, dest.latitude];
      try {
        const routes = await this.routesForPair(startLl, destLl, dto.rates, water);
        branches.push({
          status: 'ok' as const,
          destinationTower: {
            id: dest.id,
            name: dest.name,
            towerType: dest.towerType,
            latitude: dest.latitude,
            longitude: dest.longitude,
          },
          routes,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Routing gagal untuk cabang ini.';
        this.logger.warn(`FTTT branch ${start.name} -> ${dest.name} failed: ${message}`);
        branches.push({
          status: 'failed' as const,
          destinationTower: {
            id: dest.id,
            name: dest.name,
            towerType: dest.towerType,
            latitude: dest.latitude,
            longitude: dest.longitude,
          },
          message,
          routes: [],
        });
      }
    }

    const firstOk = branches.find((branch) => branch.status === 'ok');
    this.logger.log(
      `FTTT STAR ${start.name}: ${branches.filter((branch) => branch.status === 'ok').length}/${branches.length} branch(es), waterData=${water.available}`,
    );

    return {
      startTower: {
        id: start.id,
        name: start.name,
        towerType: start.towerType,
        latitude: start.latitude,
        longitude: start.longitude,
      },
      destinationTower: firstOk?.destinationTower ?? {
        id: destinations[0].id,
        name: destinations[0].name,
        towerType: destinations[0].towerType,
        latitude: destinations[0].latitude,
        longitude: destinations[0].longitude,
      },
      branches,
      areaMethod: dto.areaMethod,
      radiusMeters: dto.areaMethod === 'RADIUS' ? dto.radiusMeters : null,
      existingReferences,
      routes: firstOk?.routes ?? [],
      decisionSupport:
        'Setiap cabang STAR dihitung sendiri. Kegagalan satu tujuan tidak menghapus jalur tujuan lain. Ini bukan jalur final.',
      classificationNote:
        'Label Main Road, Local Road, dan Alternative memakai data routing OSM. Standar klasifikasi jalan JIP belum di-hardcode.',
      waterAssessment: {
        dataAvailable: water.available,
        automaticCrossingEnabled: false,
        setbackMeters: dto.rates.waterSetbackMeters ?? null,
        note: water.available
          ? 'Water crossing hanya ditandai bila geometri jalur berpotongan dengan badan air OSM. Sistem tidak membuat jalur air hanya karena jaraknya lebih pendek, dan tidak menerapkan buffer kecuali nilai setback diisi.'
          : 'Data badan air tidak tersedia pada permintaan ini. Tidak ada jalur yang ditandai sebagai water crossing.',
      },
      parameterNote:
        'Panjang kabel, manhole, handhole, splicing, tiang, dan biaya dihitung dari parameter yang diinput pada permintaan ini, bukan dari tarif tetap di sistem.',
      roiNote: 'ROI FTTT belum dihitung. Formula belum disetujui, dan ROI FTTH tidak dipakai.',
    };
  }

  async discover(dto: DiscoverFtttDto) {
    const polygon = dto.areaMethod === 'POLYGON' ? parsePolygon(dto.polygon) : [];
    const center: LngLat | undefined =
      dto.centerLon != null && dto.centerLat != null ? [dto.centerLon, dto.centerLat] : undefined;
    if (dto.areaMethod === 'RADIUS') {
      if (dto.radiusMeters == null || dto.radiusMeters <= 0 || !center) {
        throw new BadRequestException('Isi radius dan pusat area sebelum discovery.');
      }
    } else if (polygon.length < 3) {
      throw new BadRequestException('Polygon area membutuhkan minimal 3 titik.');
    }
    const area = { areaMethod: dto.areaMethod, radiusMeters: dto.radiusMeters, center, polygon };
    const [towers, links] = await Promise.all([
      this.prisma.gisTower.findMany({ take: 500, orderBy: { name: 'asc' }, select: TOWER_SELECT }),
      this.prisma.gisFiberLink.findMany({
        take: 500,
        orderBy: { updatedAt: 'desc' },
        include: {
          startTower: { select: { id: true, name: true, code: true } },
          endTower: { select: { id: true, name: true, code: true } },
        },
      }),
    ]);
    const matchedTowers = towers.filter((tower) => towerInsideArea([tower.longitude, tower.latitude], area));
    const towerIds = new Set(matchedTowers.map((tower) => tower.id));
    const matchedLinks = links.filter((link) => {
      if (towerIds.has(link.startTowerId) || towerIds.has(link.endTowerId)) return true;
      return lineInsideArea(parseStoredLine(link.coordinates), area);
    });
    return {
      towers: matchedTowers,
      fiberLinks: matchedLinks.map(presentFiberLink),
      registeredTowerCount: matchedTowers.length,
      registeredFiberLinkCount: matchedLinks.length,
      notice:
        matchedTowers.length === 0 && matchedLinks.length === 0
          ? EMPTY_DISCOVERY_NOTE
          : 'Hasil ini hanya aset yang sudah terdaftar di GIS. Data yang belum diregistrasi tidak ditampilkan sebagai “tidak ada”.',
    };
  }

  async recalculate(dto: RecalculateFtttDto) {
    const ratesError = validatePlanningRates(dto.rates);
    if (ratesError) throw new BadRequestException(ratesError);
    const coordinates = parsePolygon(dto.coordinates);
    if (coordinates.length < 2) throw new BadRequestException('Geometri jalur minimal 2 titik.');
    const west = Math.min(...coordinates.map((point) => point[0]));
    const east = Math.max(...coordinates.map((point) => point[0]));
    const south = Math.min(...coordinates.map((point) => point[1]));
    const north = Math.max(...coordinates.map((point) => point[1]));
    const water = await fetchWaterwaySegments(fetch, west - 0.01, south - 0.01, east + 0.01, north + 0.01, {
      timeoutMs: 4000,
    });
    const crossesWater = water.available
      ? routeCrossesWater(coordinates, water.segments, dto.rates.waterSetbackMeters)
      : false;
    const estimate = estimateFtttRoute(coordinates, dto.rates, 'ALTERNATIVE', crossesWater);
    return {
      calcStatus: 'current' as const,
      regeneratedRoute: false,
      crossesWater,
      distanceM: estimate.distanceM,
      foCableM: estimate.foCableM,
      manholeCount: estimate.manholes.length,
      manholes: estimate.manholes,
      handholeCount: estimate.handholes.length,
      handholes: estimate.handholes,
      poleCount: estimate.poles.length,
      poles: estimate.poles,
      spliceCount: estimate.spliceCount,
      supportingWork: estimate.supportingWork,
      estimatedCostIdr: estimate.costIdr,
      costBreakdown: estimate.costBreakdown,
      advantages: estimate.advantages,
      considerations: estimate.considerations,
      roiNote: 'ROI FTTT belum dihitung. Formula belum disetujui, dan ROI FTTH tidak dipakai.',
    };
  }

  async listFiberLinks() {
    const rows = await this.prisma.gisFiberLink.findMany({
      take: 500,
      orderBy: { updatedAt: 'desc' },
      include: {
        startTower: { select: { id: true, name: true, code: true } },
        endTower: { select: { id: true, name: true, code: true } },
      },
    });
    return rows.map(presentFiberLink);
  }

  async createFiberLink(dto: CreateFiberLinkDto, userId: string) {
    if (dto.startTowerId === dto.endTowerId) {
      throw new BadRequestException('Starting tower dan ending tower harus berbeda.');
    }
    if (!FIBER_STATUS.has(dto.workStatus) || !FIBER_SOURCE.has(dto.geometrySource)) {
      throw new BadRequestException('Status atau sumber geometri fiber link tidak dikenal.');
    }
    const coordinates = parsePolygon(dto.coordinates);
    if (coordinates.length < 2) throw new BadRequestException('Polyline fiber link minimal 2 titik.');
    const [start, end] = await Promise.all([
      this.prisma.gisTower.findUnique({ where: { id: dto.startTowerId } }),
      this.prisma.gisTower.findUnique({ where: { id: dto.endTowerId } }),
    ]);
    if (!start || !end) throw new NotFoundException('Starting tower atau ending tower tidak ditemukan.');
    const created = await this.prisma.gisFiberLink.create({
      data: {
        startTowerId: start.id,
        endTowerId: end.id,
        coordinates: coordinates as unknown as Prisma.InputJsonValue,
        workStatus: dto.workStatus as GisFiberWorkStatus,
        geometrySource: dto.geometrySource as GisFiberGeometrySource,
        notes: dto.notes?.trim() || null,
        createdById: userId,
      },
      include: {
        startTower: { select: { id: true, name: true, code: true } },
        endTower: { select: { id: true, name: true, code: true } },
      },
    });
    return presentFiberLink(created);
  }

  async deleteFiberLink(id: string) {
    const existing = await this.prisma.gisFiberLink.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Fiber link tidak ditemukan.');
    await this.prisma.gisFiberLink.delete({ where: { id } });
    return { id };
  }

  listDrafts() {
    return this.prisma.ftttPlanningDraft.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 100,
      select: { id: true, name: true, updatedAt: true, createdAt: true },
    });
  }

  async getDraft(id: string) {
    const draft = await this.prisma.ftttPlanningDraft.findUnique({ where: { id } });
    if (!draft) throw new NotFoundException('Draft planning tidak ditemukan.');
    return draft;
  }

  async saveDraft(dto: SaveFtttDraftDto, userId: string, id?: string) {
    if (!dto.payload || typeof dto.payload !== 'object' || Array.isArray(dto.payload)) {
      throw new BadRequestException('Isi draft planning tidak valid.');
    }
    const encoded = JSON.stringify(dto.payload);
    if (encoded.length > 1_500_000) throw new PayloadTooLargeException('Draft planning terlalu besar.');
    const data = {
      name: dto.name.trim(),
      payload: dto.payload as Prisma.InputJsonValue,
    };
    if (!id) {
      return this.prisma.ftttPlanningDraft.create({
        data: { ...data, createdById: userId },
        select: { id: true, name: true, updatedAt: true },
      });
    }
    const existing = await this.prisma.ftttPlanningDraft.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Draft planning tidak ditemukan.');
    return this.prisma.ftttPlanningDraft.update({
      where: { id },
      data,
      select: { id: true, name: true, updatedAt: true },
    });
  }

  async deleteDraft(id: string) {
    const existing = await this.prisma.ftttPlanningDraft.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Draft planning tidak ditemukan.');
    await this.prisma.ftttPlanningDraft.delete({ where: { id } });
    return { id };
  }

  private async routesForPair(
    start: LngLat,
    dest: LngLat,
    rates: FtttPlanningRates,
    water: { segments: Awaited<ReturnType<typeof fetchWaterwaySegments>>['segments']; available: boolean },
  ) {
    const rawRoutes = await this.loadRoutes(start, dest);
    if (rawRoutes.length === 0) {
      throw new BadRequestException(
        'Routing jalan tidak tersedia untuk pasangan tower ini. Kalkulasi tidak memakai garis lurus sebagai jalur.',
      );
    }
    const rejected: string[] = [];
    const candidates: RouteCandidate[] = [];
    for (const route of rawRoutes) {
      const linked = connectRouteToTowers(
        route.coordinates,
        start,
        dest,
        water.available ? water.segments : [],
      );
      if (!linked.connected) {
        if (linked.reason) rejected.push(linked.reason);
        continue;
      }
      candidates.push({
        coordinates: linked.coordinates,
        steps: route.steps,
        profile: route.profile,
        kind: classifyRoadKind(route.steps, route.profile),
        crossesWater: water.available
          ? routeCrossesWater(linked.coordinates, water.segments, rates.waterSetbackMeters)
          : false,
        accessAdded: linked.accessAdded,
      });
    }
    if (candidates.length === 0) {
      throw new BadRequestException(
        rejected[0] ??
          'Tidak ada jalur jalan yang tersambung ke kedua tower. Kalkulasi tidak memakai garis lurus sebagai jalur.',
      );
    }
    const picked = selectFtttRoutes(candidates);
    if (picked.length === 0) {
      throw new BadRequestException('Tidak ada jalur jalan yang cukup berbeda untuk pasangan tower ini.');
    }
    return presentFtttRoutes(picked, rates).map((route) => ({
      routeId: route.routeId,
      routeName: route.routeName,
      routeType: route.routeType,
      color: route.color,
      profile: route.profile,
      crossesWater: route.crossesWater,
      roadClass: route.kind,
      coordinates: route.coordinates,
      labelAt: midpoint(route.coordinates),
      distanceM: route.estimate.distanceM,
      foCableM: route.estimate.foCableM,
      manholeCount: route.estimate.manholes.length,
      manholes: route.estimate.manholes,
      handholeCount: route.estimate.handholes.length,
      handholes: route.estimate.handholes,
      poleCount: route.estimate.poles.length,
      poles: route.estimate.poles,
      spliceCount: route.estimate.spliceCount,
      supportingWork: route.estimate.supportingWork,
      estimatedCostIdr: route.estimate.costIdr,
      costBreakdown: route.estimate.costBreakdown,
      advantages: route.estimate.advantages,
      considerations: route.estimate.considerations,
      calcStatus: 'current' as const,
    }));
  }

  private async assertUniqueTowerCode(code: string | undefined, exceptId?: string) {
    const trimmed = code?.trim() || null;
    if (!trimmed) return null;
    const clash = await this.prisma.gisTower.findFirst({
      where: { code: trimmed, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true },
    });
    if (clash) throw new ConflictException(`Kode tower "${trimmed}" sudah dipakai.`);
    return trimmed;
  }

  private async loadRoutes(start: LngLat, end: LngLat) {
    const cacheKey = `fttt-route:v1:${start[0].toFixed(5)},${start[1].toFixed(5)};${end[0].toFixed(5)},${end[1].toFixed(5)}`;
    try {
      const cached = await this.redis.get(cacheKey);
      if (cached) return JSON.parse(cached) as Awaited<ReturnType<typeof fetchFtttRouteCandidates>>;
    } catch {
      /* cache miss on redis error */
    }
    const routes = await fetchFtttRouteCandidates(fetch, start, end);
    if (routes.length > 0) {
      try {
        await this.redis.setex(cacheKey, 86_400, JSON.stringify(routes));
      } catch {
        /* ignore cache write failure */
      }
    }
    return routes;
  }
}

function parseStoredLine(value: Prisma.JsonValue): LngLat[] {
  if (!Array.isArray(value)) return [];
  const line: LngLat[] = [];
  for (const point of value) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const lng = Number(point[0]);
    const lat = Number(point[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    line.push([lng, lat]);
  }
  return line;
}

function lineInsideArea(
  line: LngLat[],
  area: { areaMethod: 'RADIUS' | 'POLYGON'; radiusMeters?: number; center?: LngLat; polygon?: LngLat[] },
) {
  return line.some((point) => towerInsideArea(point, area));
}

function presentFiberLink(link: {
  id: string;
  startTowerId: string;
  endTowerId: string;
  coordinates: Prisma.JsonValue;
  workStatus: GisFiberWorkStatus;
  geometrySource: GisFiberGeometrySource;
  notes: string | null;
  updatedAt: Date;
  startTower: { id: string; name: string; code: string | null };
  endTower: { id: string; name: string; code: string | null };
}) {
  return {
    id: link.id,
    startTowerId: link.startTowerId,
    endTowerId: link.endTowerId,
    startTower: link.startTower,
    endTower: link.endTower,
    coordinates: parseStoredLine(link.coordinates),
    workStatus: link.workStatus,
    geometrySource: link.geometrySource,
    notes: link.notes,
    updatedAt: link.updatedAt,
  };
}
