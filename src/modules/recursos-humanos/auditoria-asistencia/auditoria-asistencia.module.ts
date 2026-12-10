import { Module } from '@nestjs/common';
import { AuditoriaAsistenciaController } from './auditoria-asistencia.controller';
import { AuditoriaAsistenciaService } from './auditoria-asistencia.service';

@Module({
  controllers: [AuditoriaAsistenciaController],
  providers: [AuditoriaAsistenciaService],
})
export class AuditoriaAsistenciaModule {}
