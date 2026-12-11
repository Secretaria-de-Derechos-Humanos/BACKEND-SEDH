import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import * as ExcelJS from 'exceljs';
import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

type RegistroExcel = Record<string, string>;

@Injectable()
export class AuditoriaAsistenciaService {
  constructor(private readonly dataSource: DataSource) {}
  async analizarArchivos(
    reporteBuffer: Buffer,
    asistenciaBuffer: Buffer,
    justificacionesBuffer: Buffer,
    email: string,
    rol: number,
  ) {
    const reporte = await this.leerExcel(reporteBuffer, 'reporte consolidado');
    const asistencia = await this.leerExcel(asistenciaBuffer, 'libro de asistencia');
    const justificaciones = await this.leerExcel(
      justificacionesBuffer,
      'archivo de justificaciones',
    );
    const personales = reporte.getWorksheet('Permisos personales');
    const oficiales = reporte.getWorksheet('Permisos oficiales');
    const tardias = reporte.getWorksheet('Llegadas tardías');
    const libroAsistencia = asistencia.getWorksheet('Hoja1');
    const hojaJustificaciones = justificaciones.getWorksheet('Hoja1');

    if (!personales || !oficiales || !tardias) {
      throw new BadRequestException(
        'El reporte consolidado debe contener las hojas Permisos personales, Permisos oficiales y Llegadas tardías.',
      );
    }

    if (!libroAsistencia) {
      throw new BadRequestException('El libro de asistencia debe contener una hoja llamada Hoja1.');
    }
    if (!hojaJustificaciones) {
      throw new BadRequestException(
        'El archivo de justificaciones debe contener una hoja llamada Hoja1.',
      );
    }

    const registrosPersonales = this.leerRegistros(personales, 1);
    const comprobantesEmergencia = await this.obtenerComprobantesEmergencia(registrosPersonales);
    const registrosOficiales = this.leerRegistros(oficiales, 1);
    const registrosTardias = this.leerRegistros(tardias, 1);
    const registrosAsistencia = this.leerRegistros(libroAsistencia, 2);
    const registrosJustificaciones = this.leerRegistros(hojaJustificaciones, 2);
    const equivalencias = this.analizarEquivalencias(
      [...registrosPersonales, ...registrosOficiales],
      registrosAsistencia,
    );
    const cruceJustificaciones = this.analizarJustificaciones(
      registrosPersonales,
      registrosOficiales,
      registrosJustificaciones,
    );
    const auditoriaAsistencia = this.analizarAsistencia(
      registrosPersonales,
      registrosOficiales,
      registrosAsistencia,
      registrosJustificaciones,
      registrosTardias,
      equivalencias,
    );
    const auditoriaTardias = this.analizarLlegadasTardias(
      registrosTardias,
      registrosAsistencia,
      equivalencias,
    );

    return {
      mensaje: 'Archivos procesados correctamente',
      solicitadoPor: email,
      rol,

      resumen: {
        permisosPersonales: registrosPersonales.length,
        permisosOficiales: registrosOficiales.length,
        llegadasTardias: registrosTardias.length,
        registrosAsistencia: registrosAsistencia.length,
        justificaciones: registrosJustificaciones.length,
      },

      estructura: {
        permisosPersonales: this.obtenerColumnas(registrosPersonales),
        permisosOficiales: this.obtenerColumnas(registrosOficiales),
        llegadasTardias: this.obtenerColumnas(registrosTardias),
        asistencia: this.obtenerColumnas(registrosAsistencia),
        justificaciones: this.obtenerColumnas(registrosJustificaciones),
      },

      equivalencias,
      cruceJustificaciones,
      auditoriaEmergencias: {
        total: comprobantesEmergencia.length,
        conComprobante: comprobantesEmergencia.filter(
          (p) => p.estadoAuditoria === 'COMPROBANTE_VERIFICADO',
        ).length,
        pendientes: comprobantesEmergencia.filter((p) => p.estadoAuditoria === 'PENDIENTE').length,
        vencidos: comprobantesEmergencia.filter((p) => p.estadoAuditoria === 'VENCIDO').length,
        archivosNoEncontrados: comprobantesEmergencia.filter(
          (p) => p.estadoAuditoria === 'ARCHIVO_NO_ENCONTRADO',
        ).length,
        resultados: comprobantesEmergencia,
      },
      auditoriaAsistencia,
      auditoriaTardias,
    };
  }

  private async leerExcel(buffer: Buffer, nombre: string): Promise<ExcelJS.Workbook> {
    try {
      const workbook = new ExcelJS.Workbook();

      const datosExcel = buffer as unknown as Parameters<typeof workbook.xlsx.load>[0];

      await workbook.xlsx.load(datosExcel);

      return workbook;
    } catch {
      throw new BadRequestException(
        `No se pudo leer el archivo de ${nombre}. Verifique que sea un Excel válido.`,
      );
    }
  }

  private leerRegistros(hoja: ExcelJS.Worksheet, filaEncabezados: number): RegistroExcel[] {
    const fila = hoja.getRow(filaEncabezados);

    const encabezados = Array.from({ length: hoja.columnCount }, (_, indice) => ({
      original: this.obtenerTexto(fila.getCell(indice + 1).value),
      clave: this.normalizarEncabezado(this.obtenerTexto(fila.getCell(indice + 1).value)),
    }));

    if (encabezados.every((encabezado) => !encabezado.clave)) {
      throw new BadRequestException(
        `No se encontraron encabezados válidos en la hoja ${hoja.name}.`,
      );
    }

    const registros: RegistroExcel[] = [];

    for (let numeroFila = filaEncabezados + 1; numeroFila <= hoja.rowCount; numeroFila++) {
      const filaActual = hoja.getRow(numeroFila);
      const registro: RegistroExcel = {};

      encabezados.forEach((encabezado, indice) => {
        if (!encabezado.clave) {
          return;
        }

        const celda = filaActual.getCell(indice + 1);

        const esCampoHora = /^(entrada|salida|hora_entrada_establecida|hora_llegada_real)$/.test(
          encabezado.clave,
        );

        registro[encabezado.clave] = esCampoHora
          ? celda.text || this.obtenerTexto(celda.value)
          : this.obtenerTexto(celda.value);
      });

      const tieneDatos = Object.values(registro).some((valor) => valor.trim().length > 0);

      if (tieneDatos) {
        registros.push(registro);
      }
    }

    return registros;
  }

  private normalizarEncabezado(valor: string): string {
    return valor
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, '_');
  }

  private obtenerColumnas(registros: RegistroExcel[]): string[] {
    return registros.length > 0 ? Object.keys(registros[0]) : [];
  }

  private analizarEquivalencias(permisos: RegistroExcel[], asistencias: RegistroExcel[]) {
    const empleadosReporte = new Map<string, Map<string, string>>();
    const empleadosAsistencia = new Map<string, Set<string>>();

    // Agrupar empleados del reporte por nombre normalizado y correo.
    for (const registro of permisos) {
      const empleado = registro['empleado']?.trim();
      const correo = registro['correo']?.trim().toLowerCase();

      if (!empleado || !correo) continue;
      const clave = this.normalizarNombre(empleado);
      if (!empleadosReporte.has(clave)) {
        empleadosReporte.set(clave, new Map<string, string>());
      }

      empleadosReporte.get(clave)!.set(correo, empleado);
    }

    // Agrupar nombres encontrados en el libro de asistencia.
    for (const registro of asistencias) {
      const nombre = registro['nombre']?.trim();

      if (!nombre) continue;

      const clave = this.normalizarNombre(nombre);

      if (!empleadosAsistencia.has(clave)) {
        empleadosAsistencia.set(clave, new Set<string>());
      }

      empleadosAsistencia.get(clave)!.add(nombre);
    }

    const coincidencias: Array<{
      empleado: string;
      nombreAsistencia: string;
      correo: string;
    }> = [];

    const pendientes: Array<{
      empleado: string;
      correo: string;
    }> = [];

    const ambiguos: Array<{
      nombre: string;
      correos: string[];
    }> = [];

    for (const [clave, empleados] of empleadosReporte) {
      // Si el mismo nombre corresponde a varios correos,
      // no asignar ninguna marcación automáticamente.
      if (empleados.size > 1) {
        ambiguos.push({
          nombre: Array.from(empleados.values())[0],
          correos: Array.from(empleados.keys()),
        });

        continue;
      }

      const [correo, empleado] = Array.from(empleados.entries())[0];
      const nombresAsistencia = empleadosAsistencia.get(clave);
      if (nombresAsistencia && nombresAsistencia.size > 0) {
        coincidencias.push({
          empleado,
          nombreAsistencia: Array.from(nombresAsistencia)[0],
          correo,
        });
      } else {
        pendientes.push({
          empleado,
          correo,
        });
      }
    }

    return {
      totalEmpleadosReporte: empleadosReporte.size,
      totalEmpleadosAsistencia: empleadosAsistencia.size,
      totalCoincidenciasExactas: coincidencias.length,
      totalPendientes: pendientes.length,
      totalAmbiguos: ambiguos.length,
      coincidencias,
      pendientes,
      ambiguos,
    };
  }

  private normalizarNombre(nombre: string): string {
    return nombre
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ');
  }

  private analizarJustificaciones(
    permisosPersonales: RegistroExcel[],
    permisosOficiales: RegistroExcel[],
    justificaciones: RegistroExcel[],
  ) {
    const normalizarFecha = (valor: string): string => {
      if (!valor) return '';

      const fecha = valor.trim();

      // Formato ISO: 2026-11-09 o 2026-11-09T...
      const iso = fecha.match(/^(\d{4})-(\d{2})-(\d{2})/);

      if (iso) {
        return `${iso[1]}-${iso[2]}-${iso[3]}`;
      }

      // Formato día/mes/año
      const local = fecha.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);

      if (local) {
        return `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}`;
      }

      return fecha;
    };

    const buscarJustificaciones = (empleado: string, fechaInicio: string, fechaFinal: string) => {
      return justificaciones.filter((justificacion) => {
        const nombreJustificacion = justificacion['nombre_del_empleado']?.trim() ?? '';

        const fechaJustificacion = normalizarFecha(
          justificacion['fecha_que_esta_justificando'] ?? '',
        );

        return (
          this.normalizarNombre(empleado) === this.normalizarNombre(nombreJustificacion) &&
          fechaJustificacion >= fechaInicio &&
          fechaJustificacion <= fechaFinal
        );
      });
    };

    const analizarPermiso = (permiso: RegistroExcel, tipo: 'personal' | 'oficial') => {
      const empleado = permiso['empleado']?.trim() ?? '';

      const fechaInicio = normalizarFecha(
        tipo === 'personal' ? (permiso['fecha'] ?? '') : (permiso['fecha_inicio'] ?? ''),
      );

      const fechaFinal = normalizarFecha(
        tipo === 'personal'
          ? (permiso['fecha'] ?? '')
          : permiso['fecha_final'] || permiso['fecha_inicio'] || '',
      );

      if (!empleado || !fechaInicio || !fechaFinal) {
        return {
          empleado,
          tipoPermiso: tipo,
          fechaInicio,
          fechaFinal,
          estado: 'no_verificable',
          motivo: 'Falta el nombre del empleado o la fecha del permiso.',
          totalJustificaciones: 0,
          justificaciones: [],
        };
      }

      const coincidencias = buscarJustificaciones(empleado, fechaInicio, fechaFinal);

      return {
        empleado,
        tipoPermiso: tipo,
        fechaInicio,
        fechaFinal,
        estado: coincidencias.length > 0 ? 'con_justificacion' : 'requiere_revision',
        motivo:
          coincidencias.length > 0
            ? 'Se encontraron justificaciones para el empleado y la fecha del permiso.'
            : 'No se encontró una justificación coincidente en el archivo adicional.',
        totalJustificaciones: coincidencias.length,
        justificaciones: coincidencias.map((justificacion) => ({
          tipo: justificacion['tipo_de_justificacion'] ?? '',
          motivo: justificacion['motivo'] ?? '',
          observaciones: justificacion['observaciones'] ?? '',
          horasADeducir: justificacion['horas_a_deducir/_cuantas_hrs_quedan_(9hrs)'] ?? '',
          fechaRecepcion: justificacion['fecha_de_recepcion'] ?? '',
        })),
      };
    };

    const resultados = [
      ...permisosPersonales.map((permiso) => analizarPermiso(permiso, 'personal')),
      ...permisosOficiales.map((permiso) => analizarPermiso(permiso, 'oficial')),
    ];

    return {
      totalPermisosAnalizados: resultados.length,
      totalConJustificacion: resultados.filter(
        (resultado) => resultado.estado === 'con_justificacion',
      ).length,
      totalSinJustificacion: resultados.filter(
        (resultado) => resultado.estado === 'requiere_revision',
      ).length,
      totalNoVerificables: resultados.filter((resultado) => resultado.estado === 'no_verificable')
        .length,
      resultados,
    };
  }

  private analizarAsistencia(
    permisosPersonales: RegistroExcel[],
    permisosOficiales: RegistroExcel[],
    asistencias: RegistroExcel[],
    justificaciones: RegistroExcel[],
    tardias: RegistroExcel[],
    equivalencias: ReturnType<AuditoriaAsistenciaService['analizarEquivalencias']>,
  ) {
    const normalizarFecha = (valor: string): string => {
      if (!valor) return '';

      const fecha = valor.trim();
      const iso = fecha.match(/^(\d{4})-(\d{2})-(\d{2})/);

      if (iso) {
        return `${iso[1]}-${iso[2]}-${iso[3]}`;
      }

      const local = fecha.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);

      if (local) {
        return `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}`;
      }

      return '';
    };

    const permisos = [
      ...permisosPersonales.map((p) => ({
        empleado: p['empleado'] ?? '',
        fechaInicio: normalizarFecha(p['fecha'] ?? ''),
        fechaFinal: normalizarFecha(p['fecha'] ?? ''),
        estado: p['estado'] ?? '',
        tipo: 'personal',
      })),
      ...permisosOficiales.map((p) => ({
        empleado: p['empleado'] ?? '',
        fechaInicio: normalizarFecha(p['fecha_inicio'] ?? ''),
        fechaFinal: normalizarFecha(p['fecha_final'] || p['fecha_inicio'] || ''),
        estado: p['estado'] ?? '',
        tipo: 'oficial',
      })),
    ];

    const resultados = asistencias
      .filter((registro) =>
        this.normalizarNombre(registro['estado_de_asistencia'] ?? '').includes('ausencia'),
      )
      .map((registro) => {
        const empleado = registro['nombre']?.trim() ?? '';
        const fecha = normalizarFecha(registro['fecha'] ?? '');

        if (!empleado || !fecha) {
          return {
            empleado,
            fecha,
            estado: 'no_verificable',
            motivo: 'Falta el nombre o la fecha del registro de asistencia.',
          };
        }

        const permisosEmpleado = permisos.filter(
          (permiso) =>
            this.normalizarNombre(permiso.empleado) === this.normalizarNombre(empleado) &&
            permiso.fechaInicio &&
            permiso.fechaFinal &&
            fecha >= permiso.fechaInicio &&
            fecha <= permiso.fechaFinal,
        );

        const permisoAprobado = permisosEmpleado.find((p) =>
          this.normalizarNombre(p.estado).includes('aprobado'),
        );

        const permisoEnProceso = permisosEmpleado.find((p) =>
          this.normalizarNombre(p.estado).includes('proceso'),
        );

        const justificacion = justificaciones.filter(
          (j) =>
            this.normalizarNombre(j['nombre_del_empleado'] ?? '') ===
              this.normalizarNombre(empleado) &&
            normalizarFecha(j['fecha_que_esta_justificando'] ?? '') === fecha,
        );
        const llegadaTardia = tardias.find((t) => {
          const correo = (t['correo_institucional'] ?? '').trim().toLowerCase();
          const fechaTardia = normalizarFecha(t['fecha_llegada'] ?? '');

          const empleadoRelacionado = equivalencias.coincidencias.find(
            (item) => item.correo.toLowerCase() === correo,
          );

          return (
            empleadoRelacionado !== undefined &&
            this.normalizarNombre(empleadoRelacionado.nombreAsistencia) ===
              this.normalizarNombre(empleado) &&
            fechaTardia === fecha
          );
        });
        if (llegadaTardia) {
          return {
            empleado,
            fecha,
            estado: 'requiere_revision',
            motivo:
              'El reloj registra ausencia, pero el Reporte Consolidado SEDH registra una llegada tardía para esta fecha. Existe evidencia de justificación; se debe revisar la discrepancia entre ambos registros.',
            justificacionLlegadaTardia: true,
            correoJustificacion: llegadaTardia['correo_institucional'],
            horaEntradaEstablecida: llegadaTardia['hora_entrada_establecida'],
            horaLlegadaReportada: llegadaTardia['hora_llegada_real'],
            minutosRetraso: llegadaTardia['minutos_de_retraso'],
            motivoLlegadaTardia: llegadaTardia['motivo'],
          };
        }
        if (permisoEnProceso) {
          return {
            empleado,
            fecha,
            estado: 'inconsistencia_detectada',
            motivo:
              'El empleado registra ausencia en el reloj y tiene un permiso en proceso de aprobación.',
            permiso: permisoEnProceso.tipo,
            estadoPermiso: permisoEnProceso.estado,
            justificaciones: justificacion.length,
          };
        }

        if (permisoAprobado) {
          return {
            empleado,
            fecha,
            estado: 'con_respaldo',
            motivo: 'La ausencia coincide con un permiso aprobado.',
            permiso: permisoAprobado.tipo,
            estadoPermiso: permisoAprobado.estado,
          };
        }

        if (justificacion.length > 0) {
          return {
            empleado,
            fecha,
            estado: 'requiere_revision',
            motivo:
              'Existe una justificación, pero no se encontró un permiso aprobado coincidente.',
            totalJustificaciones: justificacion.length,
          };
        }

        return {
          empleado,
          fecha,
          estado: 'requiere_revision',
          motivo:
            permisosEmpleado.length > 0
              ? 'Existe un permiso con estado que no respalda la ausencia.'
              : 'El reloj registra ausencia y no se encontró permiso ni justificación coincidente.',
        };
      });

    return {
      totalAusenciasReloj: resultados.length,
      totalInconsistencias: resultados.filter((r) => r.estado === 'inconsistencia_detectada')
        .length,
      totalConRespaldo: resultados.filter((r) => r.estado === 'con_respaldo').length,
      totalRequierenRevision: resultados.filter((r) => r.estado === 'requiere_revision').length,
      totalNoVerificables: resultados.filter((r) => r.estado === 'no_verificable').length,
      resultados,
    };
  }

  private analizarLlegadasTardias(
    tardias: RegistroExcel[],
    asistencias: RegistroExcel[],
    equivalencias: ReturnType<AuditoriaAsistenciaService['analizarEquivalencias']>,
  ) {
    const normalizarFecha = (valor: string): string => {
      if (!valor) return '';

      const fecha = valor.trim();
      const iso = fecha.match(/^(\d{4})-(\d{2})-(\d{2})/);

      if (iso) {
        return `${iso[1]}-${iso[2]}-${iso[3]}`;
      }

      const local = fecha.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);

      if (local) {
        return `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}`;
      }

      return '';
    };

    const normalizarHora = (valor: string): number | null => {
      if (!valor) return null;

      const texto = valor.trim().toLowerCase();

      // Excel puede entregar la hora como fracción del día.
      const numerico = Number(texto);
      if (texto !== '' && Number.isFinite(numerico) && numerico >= 0 && numerico < 1) {
        return Math.round(numerico * 24 * 60);
      }
      // ExcelJS puede entregar horas como fecha ISO (ej. 1899-12-30T06:48:42.000Z).
      const horaIso = texto.match(/t(\d{2}):(\d{2})(?::(\d{2}))?/i);

      if (horaIso) {
        const hora = Number(horaIso[1]);
        const minutos = Number(horaIso[2]);

        if (hora > 23 || minutos > 59) return null;

        return hora * 60 + minutos;
      }
      const coincidencia = texto.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/);

      if (!coincidencia) return null;

      let hora = Number(coincidencia[1]);
      const minutos = Number(coincidencia[2]);
      const periodo = coincidencia[4];

      if (minutos > 59 || hora > 23) return null;

      if (periodo === 'pm' && hora < 12) hora += 12;
      if (periodo === 'am' && hora === 12) hora = 0;

      return hora * 60 + minutos;
    };

    const resultados = tardias.map((registro) => {
      const correo = registro['correo_institucional']?.trim().toLowerCase() ?? '';
      const fecha = normalizarFecha(registro['fecha_llegada'] ?? '');
      const horaReportada = registro['hora_llegada_real'] ?? '';

      if (!correo || !fecha || !horaReportada) {
        return {
          correo,
          fecha,
          estado: 'no_verificable',
          motivo: 'Falta el correo, la fecha o la hora real de llegada en el reporte.',
        };
      }

      const empleadoRelacionado = equivalencias.coincidencias.find(
        (item) => item.correo.toLowerCase() === correo,
      );

      if (!empleadoRelacionado) {
        return {
          correo,
          fecha,
          estado: 'no_verificable',
          motivo:
            'No existe una equivalencia exacta entre el correo del reporte y el nombre del reloj.',
        };
      }

      const marcaciones = asistencias.filter(
        (asistencia) =>
          this.normalizarNombre(asistencia['nombre'] ?? '') ===
            this.normalizarNombre(empleadoRelacionado.nombreAsistencia) &&
          normalizarFecha(asistencia['fecha'] ?? '') === fecha,
      );

      if (marcaciones.length !== 1) {
        return {
          empleado: empleadoRelacionado.empleado,
          correo,
          fecha,
          estado: 'no_verificable',
          motivo:
            marcaciones.length === 0
              ? 'No se encontró una marcación de asistencia para el empleado en esa fecha.'
              : 'Se encontraron varias marcaciones para el mismo empleado y fecha.',
        };
      }

      const asistencia = marcaciones[0];
      const horaReloj = asistencia['entrada'] ?? '';
      const minutosReporte = normalizarHora(horaReportada);
      const minutosReloj = normalizarHora(horaReloj);

      if (minutosReporte === null || minutosReloj === null) {
        return {
          empleado: empleadoRelacionado.empleado,
          correo,
          fecha,
          horaReportada,
          horaReloj,
          estado: 'no_verificable',
          motivo: 'No fue posible interpretar alguna de las horas para compararlas.',
        };
      }

      const diferenciaMinutos = Math.abs(minutosReporte - minutosReloj);

      return {
        empleado: empleadoRelacionado.empleado,
        correo,
        fecha,
        horaEstablecida: registro['hora_entrada_establecida'] ?? '',
        horaReportada,
        horaReloj,
        minutosRetrasoReportados: registro['minutos_de_retraso'] ?? '',
        diferenciaMinutos,
        estado: diferenciaMinutos <= 1 ? 'coincide' : 'inconsistencia_detectada',
        motivo:
          diferenciaMinutos <= 1
            ? 'La hora real del reporte coincide con la marcación del reloj.'
            : 'La hora real del reporte no coincide con la entrada registrada en el reloj.',
      };
    });

    return {
      totalLlegadasAnalizadas: resultados.length,
      totalCoinciden: resultados.filter((r) => r.estado === 'coincide').length,
      totalInconsistencias: resultados.filter((r) => r.estado === 'inconsistencia_detectada')
        .length,
      totalNoVerificables: resultados.filter((r) => r.estado === 'no_verificable').length,
      resultados,
    };
  }

  private obtenerTexto(valor: ExcelJS.CellValue): string {
    if (valor === null || valor === undefined) {
      return '';
    }

    if (valor instanceof Date) {
      return valor.toISOString();
    }

    if (typeof valor === 'object') {
      if ('text' in valor && typeof valor.text === 'string') {
        return valor.text.trim();
      }

      if ('result' in valor) {
        return this.obtenerTexto(valor.result as ExcelJS.CellValue);
      }

      if ('richText' in valor && Array.isArray(valor.richText)) {
        return valor.richText
          .map((parte) => parte.text)
          .join('')
          .trim();
      }

      return '';
    }

    return String(valor).trim();
  }

  private async obtenerComprobantesEmergencia(registrosPersonales: RegistroExcel[]) {
    const normalizarCorreo = (valor: string): string => valor.trim().toLowerCase();

    const normalizarFecha = (valor: string): string => {
      if (!valor) return '';

      const fecha = valor.trim();

      const iso = fecha.match(/^(\d{4})-(\d{2})-(\d{2})/);

      if (iso) {
        return `${iso[1]}-${iso[2]}-${iso[3]}`;
      }

      const local = fecha.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);

      if (local) {
        return `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}`;
      }

      return '';
    };

    const combinaciones = new Map<string, { correo: string; fecha: string }>();

    for (const registro of registrosPersonales) {
      const correo = normalizarCorreo(registro['emailinstitucional'] ?? '');
      const fecha = normalizarFecha(registro['fecha'] ?? '');

      if (!correo || !fecha) continue;

      const clave = `${correo}|${fecha}`;

      combinaciones.set(clave, { correo, fecha });
    }

    if (combinaciones.size === 0) {
      return [];
    }

    const permisos = await this.dataSource.query(
      `
      SELECT
        pp.idpermisopersonal,
        LOWER(TRIM(pp.emailinstitucional)) AS correo,
        pp.fecsolicitud::date::text AS fecha,
        COALESCE(pp.catemergencia, false) AS emergencia,
        pp.estado_comprobante,
        pp.referenciadocumento,
        pp.fecha_limite_comprobante,
        pp.fecha_entrega_comprobante
      FROM rrhh.permisos_personales pp
      INNER JOIN jsonb_to_recordset($1::jsonb)
        AS reporte(correo text, fecha date)
        ON LOWER(TRIM(pp.emailinstitucional)) = reporte.correo
        AND pp.fecsolicitud::date = reporte.fecha
      WHERE pp.catemergencia = true
    `,
      [JSON.stringify([...combinaciones.values()])],
    );

    const directorioPermitido = resolve(process.cwd(), 'uploads/permisos-personales');

    return permisos.map((permiso) => {
      const referencia = permiso.referenciadocumento?.trim() ?? '';

      let archivoExiste = false;

      if (referencia) {
        const rutaArchivo = resolve(process.cwd(), referencia);
        const rutaRelativa = relative(directorioPermitido, rutaArchivo);

        const rutaSegura =
          rutaRelativa !== '' && !rutaRelativa.startsWith('..') && !isAbsolute(rutaRelativa);

        archivoExiste = rutaSegura && existsSync(rutaArchivo);
      }

      let estadoAuditoria = 'SIN_COMPROBANTE';

      if (permiso.estado_comprobante === 'ENTREGADO') {
        estadoAuditoria = archivoExiste ? 'COMPROBANTE_VERIFICADO' : 'ARCHIVO_NO_ENCONTRADO';
      } else if (permiso.estado_comprobante === 'PENDIENTE') {
        estadoAuditoria = 'PENDIENTE';
      } else if (permiso.estado_comprobante === 'VENCIDO') {
        estadoAuditoria = 'VENCIDO';
      }

      return {
        ...permiso,
        archivoExiste,
        estadoAuditoria,
      };
    });
  }
}
