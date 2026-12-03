import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ReportePermisosMesDto } from './dto/reporte-permisos-mes.dto';
import { ReporteConsolidadoDto } from './dto/reporte-consolidado.dto';
@Injectable()
export class ReportesPermisosService {
  private readonly logger = new Logger(ReportesPermisosService.name);
  constructor(private readonly dataSource: DataSource) {}

  async reportePermisosMes(dto: ReportePermisosMesDto, email: string, rol: number) {
    try {
      const rows = await this.dataSource.query(
        `
        SELECT rrhh.cargar_reporte_permisos_empleados_mes(
          $1::integer,
          $2::integer,
          $3::character varying,
          $4::integer,
          $5::integer
        ) AS resultado
        `,
        [Number(dto.mes), Number(dto.anio), email, Number(rol), Number(dto.idmodulo)],
      );

      return (
        rows[0]?.resultado ?? {
          reportePermisos: [],
        }
      );
    } catch (error: unknown) {
      this.logger.error(
        'Error en reportePermisosMes',
        error instanceof Error ? error.stack : String(error),
      );

      throw new InternalServerErrorException('No se pudo generar el reporte de permisos');
    }
  }

  async reporteConsolidado(dto: ReporteConsolidadoDto) {
    try {
      const mes = Number(dto.mes);
      const anio = Number(dto.anio);

      const fechaInicio = `${anio}-${String(mes).padStart(2, '0')}-01`;

      const siguienteMes = new Date(Date.UTC(anio, mes, 1));
      const fechaFinExclusiva = siguienteMes.toISOString().slice(0, 10);

      // ============================================
      // PERMISOS PERSONALES: MANUALES Y NORMALES
      // ============================================
      const permisosPersonales = await this.dataSource.query(
        `
        SELECT
          pp.idpermisopersonal AS "idPermiso",
          pp.emailinstitucional AS "emailInstitucional",
          pp.fecsolicitud AS fecha,
          pp.horsolicitadas::text AS horas,
          hd.hordisponibles::text AS "horasDisponibles",
          pp.motivo,
          pp.catemergencia AS emergencia,
          pp.horsalida::text AS "horaSalida",
          pp.horretorno::text AS "horaRegreso",
          pp.estadoretorno AS "estadoRetorno",
          pp.observacion,
          pp.referenciadocumento AS "referenciaDocumento",
          COALESCE(UPPER(TRIM(es.nomestado)), 'SIN ESTADO') AS estado,
          CONCAT_WS(
            ' ',
            e.prinombre,
            e.segnombre,
            e.priapellido,
            e.segapellido
          ) AS empleado,
          d.nomdependencia AS dependencia,
          pp.creadoen AS "fechaRegistro",
          pp.creadopor AS "registradoPor",
          pp.esmanual AS "registroManual"
        FROM rrhh.permisos_personales pp
        LEFT JOIN rrhh.estados_solicitudes es
          ON es.idestadosolicitud = pp.idestadosolicitud
        LEFT JOIN rrhh.empleados e
          ON LOWER(TRIM(e.emailinstitucional)) =
             LOWER(TRIM(pp.emailinstitucional))
        LEFT JOIN rrhh.cargos c
          ON c.idcargo = e.idcargo
        LEFT JOIN rrhh.dependencias d
          ON d.iddependencia = c.iddependencia
        LEFT JOIN rrhh.horas_disponibles hd
          ON LOWER(TRIM(hd.emailinstitucional)) =
             LOWER(TRIM(pp.emailinstitucional))
         AND hd.periodo_saldo =
             DATE_TRUNC('month', pp.fecsolicitud)::date
        WHERE pp.fecsolicitud >= $1::date
          AND pp.fecsolicitud < $2::date
        ORDER BY pp.fecsolicitud DESC, empleado ASC
        `,
        [fechaInicio, fechaFinExclusiva],
      );

      // ============================================
      // PERMISOS OFICIALES: MANUALES Y NORMALES
      // ============================================
      const permisosOficiales = await this.dataSource.query(
        `
        SELECT
          po.idpermisooficial AS "idPermiso",
          po.emailinstitucional AS "emailInstitucional",
          po.fecsolicitud AS fechaSolicitud,
          po.fecinicio AS "fechaInicio",
          po.fecfinal AS "fechaFinal",
          po.diaslaborables AS "diasLaborables",
          hd.hordisponibles::text AS "horasDisponibles",
          po.horsalida::text AS "horaSalida",
          po.horretorno::text AS "horaRegreso",
          po.motivo,
          po.observacion,
          po.referenciadocumento AS "referenciaDocumento",
          COALESCE(UPPER(TRIM(es.nomestado)), 'SIN ESTADO') AS estado,
          CONCAT_WS(
            ' ',
            e.prinombre,
            e.segnombre,
            e.priapellido,
            e.segapellido
          ) AS empleado,
          d.nomdependencia AS dependencia,
          po.creadoen AS "fechaRegistro",
          po.creadopor AS "registradoPor",
          po.esmanual AS "registroManual"
        FROM rrhh.permisos_oficiales po
        LEFT JOIN rrhh.estados_solicitudes es
          ON es.idestadosolicitud = po.idestadosolicitud
        LEFT JOIN rrhh.empleados e
          ON LOWER(TRIM(e.emailinstitucional)) =
             LOWER(TRIM(po.emailinstitucional))
        LEFT JOIN rrhh.cargos c
          ON c.idcargo = e.idcargo
        LEFT JOIN rrhh.dependencias d
          ON d.iddependencia = c.iddependencia
        LEFT JOIN rrhh.horas_disponibles hd
          ON LOWER(TRIM(hd.emailinstitucional)) =
             LOWER(TRIM(po.emailinstitucional))
         AND hd.periodo_saldo =
             DATE_TRUNC('month', COALESCE(po.fecinicio, po.fecsolicitud))::date
        WHERE po.fecinicio <= ($2::date - INTERVAL '1 day')
          AND po.fecfinal >= $1::date
        ORDER BY po.fecinicio DESC, empleado ASC
        `,
        [fechaInicio, fechaFinExclusiva],
      );

      // ============================================
      // LLEGADAS TARDÍAS
      // ============================================
      const llegadasTardias = await this.dataSource.query(
        `
        SELECT
          j.idjustificacion AS "idJustificacion",
          j.emailinstitucional AS "emailInstitucional",
          j.fecha_llegada AS "fechaLlegada",
          j.hora_entrada_establecida::text AS "horaEntradaEstablecida",
          j.hora_llegada_real::text AS "horaLlegadaReal",
          j.minutos_retraso AS "minutosRetraso",
          j.motivo,
          j.referenciadocumento AS "referenciaDocumento",
          j.hora_salida::text AS "horaSalida",
          j.hora_regreso::text AS "horaRegreso",
          j.observacion,
          j.estado,
          j.minutos_descontados AS "minutosDescontados",
          hd.hordisponibles::text AS "horasDisponibles",
          j.creadoen AS "fechaRegistro",
          j.creadopor AS "registradoPor",
          j.actualizadoen AS "fechaActualizacion",
          j.actualizadopor AS "actualizadoPor",
          CONCAT_WS(
            ' ',
            e.prinombre,
            e.segnombre,
            e.priapellido,
            e.segapellido
          ) AS empleado,
          d.nomdependencia AS dependencia
        FROM rrhh.justificaciones_llegadas_tardias j
        LEFT JOIN rrhh.empleados e
          ON LOWER(TRIM(e.emailinstitucional)) =
             LOWER(TRIM(j.emailinstitucional))
        LEFT JOIN rrhh.cargos c
          ON c.idcargo = e.idcargo
        LEFT JOIN rrhh.dependencias d
          ON d.iddependencia = c.iddependencia
        LEFT JOIN rrhh.horas_disponibles hd
          ON LOWER(TRIM(hd.emailinstitucional)) =
             LOWER(TRIM(j.emailinstitucional))
         AND hd.periodo_saldo =
             DATE_TRUNC('month', j.fecha_llegada)::date
        WHERE j.fecha_llegada >= $1::date
          AND j.fecha_llegada < $2::date
        ORDER BY j.fecha_llegada DESC, empleado ASC
        `,
        [fechaInicio, fechaFinExclusiva],
      );

      return {
        status: 'OK',
        data: {
          permisosPersonales,
          permisosOficiales,
          llegadasTardias,
        },
      };
    } catch (error: unknown) {
      this.logger.error(
        'Error en reporteConsolidado',
        error instanceof Error ? error.stack : String(error),
      );

      throw new InternalServerErrorException('No se pudo generar el reporte consolidado');
    }
  }
}
