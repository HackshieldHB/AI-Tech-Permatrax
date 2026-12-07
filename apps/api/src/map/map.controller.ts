import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Header,
  Res,
  Req,
  Query,
} from '@nestjs/common'; // FIX: GIS + legacy map API
import { MapDrawing } from '@permatrack/db';
import { Role } from '@prisma/client'; // FIX: typed GIS roles
import { Response } from 'express';
import { ApiTags, ApiOperation, ApiParam } from '@nestjs/swagger';
import { MapService } from './map.service';
import { FtttGisService } from './fttt-gis.service';
import {
  CalculateFtttDto,
  CreateFiberLinkDto,
  CreateGisTowerDto,
  DiscoverFtttDto,
  RecalculateFtttDto,
  SaveFtttDraftDto,
  UpsertGisTowerDto,
} from './fttt-gis.dto';
import { parseMvtTilePathParams } from './map-tile-params';
import { Public } from '../auth/decorators/public.decorator'; // FIX: MVT / MapViewer tanpa JWT
import { Roles } from '../auth/decorators/roles.decorator'; // FIX: gate GIS endpoints
import { TimeoutMs } from '../common/decorators/timeout-ms.decorator';
import { IsNumber, IsString, IsOptional, IsIn } from 'class-validator';

// FIX: DTO class so ValidationPipe allows polygon fields
class CalculateFtthDto {
  @IsNumber()
  targetLat: number;

  @IsNumber()
  targetLon: number;

  @IsNumber()
  backboneLat: number;

  @IsNumber()
  backboneLon: number;

  @IsIn(['URBAN', 'SUBURBAN', 'RURAL'])
  areaType: 'URBAN' | 'SUBURBAN' | 'RURAL';

  @IsNumber()
  areaRadiusMeters: number;

  @IsOptional()
  @IsString()
  backboneOwner?: string;

  // FIX: polygon mode — optional, skipped by whitelist
  @IsOptional()
  @IsNumber()
  polygonAreaSqM?: number;

  @IsOptional()
  @IsNumber()
  polygonCentroidLat?: number;

  @IsOptional()
  @IsNumber()
  polygonCentroidLon?: number;

  // JLM Issue 3A: user-selected ODP port capacity (1:8 / 1:16) — drives ODP count
  @IsOptional()
  @IsIn([8, 16])
  odpPortCapacity?: 8 | 16;

  // JLM Issue B: user-configurable pole spacing (meters) for automatic pole planning
  @IsOptional()
  @IsNumber()
  poleSpacingMeters?: number;
}

// FIX: roles that can access GIS map API
// FIX MAP_VIEWER: added so JLM external users can run area calc, view layers,
// view clusters, use fiber-backbone / route / snap / buildings / multi-route.
const GIS_ROLES = [
  Role.SURVEYOR_FTTH,
  Role.SURVEYOR_FTTB,
  Role.SURVEYOR_FTTT,
  Role.PM_FTTH,
  Role.PM_FTTB,
  Role.PM_FTTT,
  Role.PM_SENIOR,
  Role.DESIGNER,
  Role.OPERATIONAL_MANAGER,
  Role.GENERAL_MANAGER,
  Role.ADMIN,
  Role.MAP_VIEWER, // FIX: JLM read-only GIS access — calculate, layers, clusters, etc.
];

// Tower, fiber-link, and planning-draft writes. Map viewers stay read-only.
const FTTT_WRITE_ROLES = GIS_ROLES.filter((role) => role !== Role.MAP_VIEWER);

@ApiTags('Map')
@Controller('map')
export class MapController {
  constructor(
    private readonly mapService: MapService,
    private readonly ftttGisService: FtttGisService,
  ) {}

  @Public() // FIX: tile fetch from MapLibre tanpa Authorization
  @Get('tiles/:z/:x/:y.pbf')
  @ApiOperation({ summary: 'Get MVT vectors for the Homepass layer' })
  @ApiParam({ name: 'z', type: 'number', description: 'Zoom level' })
  @ApiParam({ name: 'x', type: 'number', description: 'X tile coordinate' })
  @ApiParam({ name: 'y', type: 'number', description: 'Y tile coordinate' })
  @Header('Content-Type', 'application/x-protobuf')
  @Header('Access-Control-Allow-Origin', '*')
  async getTile(
    @Param() params: { z: string; x: string; y: string },
    @Res() res: Response,
  ) {
    const { z, x, y } = parseMvtTilePathParams(params);
    const tileBuffer = await this.mapService.getHomepassTile(z, x, y);
    if (tileBuffer.length === 0) {
      res.status(204).send();
      return;
    }
    res.send(tileBuffer);
  }

  @Public() // FIX: MapViewer analyze tanpa JWT
  @Post('analyze-cluster')
  @ApiOperation({
    summary: 'Analyze Homepasses intersected natively within a transmitted GeoJSON Polygon',
  })
  async analyzeCluster(@Body() geoJsonPolygon: unknown) {
    return this.mapService.analyzeCluster(geoJsonPolygon);
  }

  @Public() // FIX: drawings list untuk kompatibilitas MapViewer
  @Get('drawings')
  @ApiOperation({ summary: 'Extract saved geopolitical bounded arrays locally' })
  async getDrawings(@Query('limit') limit?: string): Promise<MapDrawing[]> {
    const n = limit != null ? parseInt(limit, 10) : undefined;
    return this.mapService.getDrawings(Number.isFinite(n) ? n : undefined);
  }

  @Public() // FIX: save drawing dari MapViewer
  @Post('drawings')
  @ApiOperation({
    summary: 'Transcode boundary payloads mapping geometries natively into Postgres',
  })
  async saveDrawing(
    @Body() data: { geojson: unknown; color: string },
  ): Promise<MapDrawing> {
    return this.mapService.saveDrawing(data);
  }

  @Public() // FIX: delete drawing dari MapViewer
  @Delete('drawings/:id')
  @ApiOperation({ summary: 'Erase boundary polygons exclusively bounding map logic' })
  async deleteDrawing(@Param('id') id: string): Promise<MapDrawing> {
    return this.mapService.deleteDrawing(id);
  }

  // FIX: Get permit clusters for map (bbox + limit — Sprint 2 performance)
  @Get('clusters')
  @Roles(...GIS_ROLES)
  async getClusters(@Query('bbox') bbox?: string, @Query('limit') limit?: string) {
    const n = limit != null ? parseInt(limit, 10) : undefined;
    return this.mapService.getPermitClusters(bbox ?? null, Number.isFinite(n) ? n : undefined);
  }

  // FIX: Update cluster pin location
  @Patch('clusters/:id/coordinates')
  @Roles(
    Role.SURVEYOR_FTTH,
    Role.SURVEYOR_FTTB,
    Role.SURVEYOR_FTTT,
    Role.PM_FTTH,
    Role.PM_FTTB,
    Role.PM_FTTT,
    Role.PM_SENIOR,
    Role.ADMIN,
  )
  async updateCoordinates(
    @Param('id') id: string,
    @Body()
    body: {
      latitude: number;
      longitude: number;
      rwName?: string;
    },
  ) {
    return this.mapService.updateClusterCoordinates(id, body);
  }

  // FIX: KMZ layers — bounded list
  @Get('layers')
  @Roles(...GIS_ROLES)
  async getLayers(@Query('limit') limit?: string) {
    const n = limit != null ? parseInt(limit, 10) : undefined;
    return this.mapService.getGisLayers(Number.isFinite(n) ? n : undefined);
  }

  // FIX: Save KMZ layer (GeoJSON dari frontend)
  // FIX MAP_VIEWER: JLM must be able to upload and persist KMZ layers on GIS Maps
  @Post('layers')
  @Roles(
    Role.SURVEYOR_FTTH,
    Role.SURVEYOR_FTTB,
    Role.SURVEYOR_FTTT,
    Role.PM_FTTH,
    Role.PM_FTTB,
    Role.PM_FTTT,
    Role.PM_SENIOR,
    Role.DESIGNER,
    Role.ADMIN,
    Role.MAP_VIEWER, // FIX: JLM can save their own KMZ layers
  )
  async saveLayer(
    @Body()
    body: {
      name: string;
      fileUrl: string;
      geoJson: unknown;
      color?: string;
    },
    @Req() req: { user: { userId: string } },
  ) {
    return this.mapService.saveGisLayer(body, req.user.userId);
  }

  // FIX: Toggle layer visibility
  @Patch('layers/:id/visibility')
  @Roles(...GIS_ROLES)
  async toggleLayer(
    @Param('id') id: string,
    @Body() body: { isVisible: boolean },
  ) {
    return this.mapService.toggleGisLayer(id, body.isVisible);
  }

  // FIX: Delete KMZ layer — MAP_VIEWER (JLM) can delete their own uploaded layers
  @Delete('layers/:id')
  @Roles(
    Role.ADMIN,
    Role.PM_FTTH,
    Role.PM_FTTB,
    Role.PM_FTTT,
    Role.PM_SENIOR,
    Role.DESIGNER,
    Role.MAP_VIEWER, // FIX: JLM user dapat hapus KMZ layer yang mereka upload sendiri
  )
  async deleteLayer(@Param('id') id: string) {
    return this.mapService.deleteGisLayer(id);
  }

  // FIX: Proxy Overpass API (hindari CORS browser)
  @Get('fiber-backbone')
  @Roles(...GIS_ROLES)
  async getFiberBackbone(
    @Query('lat') lat: string,
    @Query('lon') lon: string,
    @Query('radius') radius?: string,
  ) {
    return this.mapService.getFiberBackbone(
      parseFloat(lat),
      parseFloat(lon),
      radius ? parseInt(radius, 10) : 5000,
    );
  }

  // FIX: POST /map/route — road-following route proxy (OSRM → Valhalla → straight line)
  @Post('route')
  @Roles(...GIS_ROLES)
  @TimeoutMs(30000)
  async getRoute(
    @Body()
    body: {
      fromLng: number;
      fromLat: number;
      toLng: number;
      toLat: number;
      // GIS Issue 9: 'foot' = routing kabel — mengabaikan aturan arah lalu lintas
      profile?: 'driving' | 'walking' | 'foot';
    },
  ) {
    return this.mapService.getRoute(
      body.fromLng,
      body.fromLat,
      body.toLng,
      body.toLat,
      body.profile || 'driving',
    );
  }

  // FIX: POST /map/snap — snap point to nearest road (OSRM nearest)
  @Post('snap')
  @Roles(...GIS_ROLES)
  @TimeoutMs(15000)
  async snapToRoad(@Body() body: { lng: number; lat: number }) {
    return this.mapService.snapPointToRoad(body.lng, body.lat);
  }

  // FIX: GET /map/buildings — OSM buildings in radius (Overpass)
  @Get('buildings')
  @Roles(...GIS_ROLES)
  @TimeoutMs(45000)
  async getBuildings(
    @Query('lat') lat: string,
    @Query('lon') lon: string,
    @Query('radius') radius?: string,
    @Query('south') south?: string,
    @Query('west') west?: string,
    @Query('north') north?: string,
    @Query('east') east?: string,
  ) {
    const box = [south, west, north, east].map((value) => Number(value));
    const bbox = box.every((n) => Number.isFinite(n))
      ? { south: box[0], west: box[1], north: box[2], east: box[3] }
      : undefined;
    return this.mapService.getBuildings(
      parseFloat(lat),
      parseFloat(lon),
      radius ? Math.min(parseInt(radius, 10), 2000) : 500,
      bbox,
    );
  }

  // FIX: POST /map/multi-route — batch routing in 1 OSRM call
  @Post('multi-route')
  @Roles(...GIS_ROLES)
  @TimeoutMs(45000)
  async getMultiRoute(
    @Body()
    body: {
      waypoints: Array<[number, number]>;
      // GIS Issue 9: 'foot' = routing kabel — mengabaikan aturan arah lalu lintas
      profile?: 'driving' | 'walking' | 'foot';
    },
  ) {
    return this.mapService.getMultiRoute(body.waypoints, body.profile || 'driving'); // FIX
  }

  @Post('calculate')
  @Roles(...GIS_ROLES)
  async calculate(@Body() body: CalculateFtthDto) {
    return this.mapService.calculateFtthNetwork(body);
  }

  // GIS FTTT — tower registry and tower-to-tower planning. FTTH calculate is unchanged.
  @Get('fttt/towers')
  @Roles(...GIS_ROLES)
  listFtttTowers() {
    return this.ftttGisService.listTowers();
  }

  @Post('fttt/towers')
  @Roles(...FTTT_WRITE_ROLES)
  createFtttTower(@Body() body: CreateGisTowerDto, @Req() req: { user: { userId: string } }) {
    return this.ftttGisService.createTower(body, req.user.userId);
  }

  @Patch('fttt/towers/:id')
  @Roles(...FTTT_WRITE_ROLES)
  updateFtttTower(@Param('id') id: string, @Body() body: UpsertGisTowerDto) {
    return this.ftttGisService.updateTower(id, body);
  }

  @Delete('fttt/towers/:id')
  @Roles(...FTTT_WRITE_ROLES)
  deleteFtttTower(@Param('id') id: string) {
    return this.ftttGisService.deleteTower(id);
  }

  @Get('fttt/fiber-links')
  @Roles(...GIS_ROLES)
  listFtttFiberLinks() {
    return this.ftttGisService.listFiberLinks();
  }

  @Post('fttt/fiber-links')
  @Roles(...FTTT_WRITE_ROLES)
  createFtttFiberLink(@Body() body: CreateFiberLinkDto, @Req() req: { user: { userId: string } }) {
    return this.ftttGisService.createFiberLink(body, req.user.userId);
  }

  @Delete('fttt/fiber-links/:id')
  @Roles(...FTTT_WRITE_ROLES)
  deleteFtttFiberLink(@Param('id') id: string) {
    return this.ftttGisService.deleteFiberLink(id);
  }

  @Post('fttt/discover')
  @Roles(...GIS_ROLES)
  discoverFttt(@Body() body: DiscoverFtttDto) {
    return this.ftttGisService.discover(body);
  }

  @Post('fttt/calculate')
  @Roles(...GIS_ROLES)
  @TimeoutMs(90000)
  calculateFttt(@Body() body: CalculateFtttDto) {
    return this.ftttGisService.calculate(body);
  }

  @Post('fttt/recalculate')
  @Roles(...GIS_ROLES)
  @TimeoutMs(60000)
  recalculateFttt(@Body() body: RecalculateFtttDto) {
    return this.ftttGisService.recalculate(body);
  }

  @Get('fttt/drafts')
  @Roles(...GIS_ROLES)
  listFtttDrafts() {
    return this.ftttGisService.listDrafts();
  }

  @Get('fttt/drafts/:id')
  @Roles(...GIS_ROLES)
  getFtttDraft(@Param('id') id: string) {
    return this.ftttGisService.getDraft(id);
  }

  @Post('fttt/drafts')
  @Roles(...FTTT_WRITE_ROLES)
  createFtttDraft(@Body() body: SaveFtttDraftDto, @Req() req: { user: { userId: string } }) {
    return this.ftttGisService.saveDraft(body, req.user.userId);
  }

  @Patch('fttt/drafts/:id')
  @Roles(...FTTT_WRITE_ROLES)
  updateFtttDraft(
    @Param('id') id: string,
    @Body() body: SaveFtttDraftDto,
    @Req() req: { user: { userId: string } },
  ) {
    return this.ftttGisService.saveDraft(body, req.user.userId, id);
  }

  @Delete('fttt/drafts/:id')
  @Roles(...FTTT_WRITE_ROLES)
  deleteFtttDraft(@Param('id') id: string) {
    return this.ftttGisService.deleteDraft(id);
  }
}
