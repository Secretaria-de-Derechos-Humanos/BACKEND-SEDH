import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Post,
  Req,
  UnauthorizedException,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { memoryStorage } from 'multer';

import { JwtAuthGuard } from '../../../core/auth/guards/jwt-auth.guard';
import { JwtPayload } from '../../../core/auth/strategies/jwt.strategy';
import { AuditoriaAsistenciaService } from './auditoria-asistencia.service';

type RequestAutenticado = Request & {
  user?: JwtPayload;
};

type ArchivosAuditoria = {
  reporteConsolidado?: Express.Multer.File[];
  asistencia?: Express.Multer.File[];
  justificaciones?: Express.Multer.File[];
};

@ApiTags('Auditoría de Asistencia')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard)
@Controller('rrhh/auditoria-asistencia')
export class AuditoriaAsistenciaController {
  constructor(private readonly auditoriaAsistenciaService: AuditoriaAsistenciaService) {}

  @Post('analizar')
  @ApiOperation({
    summary: 'Analizar el reporte consolidado SEDH contra el libro de asistencia',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['reporteConsolidado', 'asistencia', 'justificaciones'],
      properties: {
        reporteConsolidado: {
          type: 'string',
          format: 'binary',
          description: 'Reporte consolidado SEDH en formato XLSX',
        },
        asistencia: {
          type: 'string',
          format: 'binary',
          description: 'Libro de asistencia en formato XLSX',
        },
        justificaciones: {
          type: 'string',
          format: 'binary',
          description: 'Registro adicional de justificaciones de Recursos Humanos en formato XLSX',
        },
      },
    },
  })
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'reporteConsolidado', maxCount: 1 },
        { name: 'asistencia', maxCount: 1 },
        { name: 'justificaciones', maxCount: 1 },
      ],
      {
        storage: memoryStorage(),
        limits: {
          fileSize: 15 * 1024 * 1024,
          files: 3,
        },
        fileFilter: (_req, file, callback) => {
          const extension = file.originalname.toLowerCase();

          if (!extension.endsWith('.xlsx')) {
            return callback(
              new BadRequestException('Solo se permiten archivos Excel .xlsx'),
              false,
            );
          }

          callback(null, true);
        },
      },
    ),
  )
  async analizar(@Req() request: RequestAutenticado, @UploadedFiles() archivos: ArchivosAuditoria) {
    const usuario = request.user;
    const email = usuario?.email?.trim();

    if (!usuario || !email) {
      throw new UnauthorizedException('No se pudo identificar al usuario autenticado');
    }

    const rolPermitido = usuario.roles?.find((rol) => [3, 5].includes(Number(rol.r)));

    if (!rolPermitido) {
      throw new ForbiddenException(
        'El usuario no tiene permisos para realizar auditorías de asistencia',
      );
    }

    const reporteConsolidado = archivos?.reporteConsolidado?.[0];
    const asistencia = archivos?.asistencia?.[0];
    const justificaciones = archivos?.justificaciones?.[0];

    if (!reporteConsolidado || !asistencia || !justificaciones) {
      throw new BadRequestException(
        'Debe proporcionar el reporte consolidado, el libro de asistencia y las justificaciones',
      );
    }

    return this.auditoriaAsistenciaService.analizarArchivos(
      reporteConsolidado.buffer,
      asistencia.buffer,
      justificaciones.buffer,
      email,
      Number(rolPermitido.r),
    );
  }
}
