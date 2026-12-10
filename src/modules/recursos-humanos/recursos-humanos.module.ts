import { Module } from '@nestjs/common';
import { CatalogosModule } from './catalogos/catalogos.module';
import { EmpleadosModule } from './empleados/empleados.module';
import { PermisosOficialesModule } from './solicitudes/permisos-oficiales/permisos-oficiales.module';
import { PermisosPersonalesModule } from './solicitudes/permisos-personales/permisos-personales.module';
import { VacacionesModule } from './solicitudes/vacaciones/vacaciones.module';
import { SolicitudesEmpleadosModule } from './solicitudes/solicitudes-empleados/solicitudes-empleados.module';
import { SolicitudesJefeInmediatoModule } from './solicitudes/solicitudes-jefe-inmediato/solicitudes-jefe-inmediato.module';
import { SolicitudesSubgerenteRrhhModule } from './solicitudes/solicitudes-subgerente-rrhh/solicitudes-subgerente-rrhh.module';
import { SolicitudesAgenteSeguridadModule } from './solicitudes/solicitudes-agente-seguridad/solicitudes-agente-seguridad.module';
import { ReportesPermisosModule } from './reportes-permisos/reportes-permisos.module';
import { AprobacionesModule } from './aprobaciones/aprobaciones.module';
import { NotificacionesModule } from './notificaciones/notificaciones.module';
import { ConstanciasModule } from './constancias/constancias.module';
import { SaldoMensualModule } from './solicitudes/saldo-mensual/saldo-mensual.module';
import { AuditoriaAsistenciaModule } from './auditoria-asistencia/auditoria-asistencia.module';
@Module({
  imports: [
    CatalogosModule,
    EmpleadosModule,
    PermisosOficialesModule,
    PermisosPersonalesModule,
    VacacionesModule,
    ConstanciasModule,
    SolicitudesEmpleadosModule,
    SolicitudesJefeInmediatoModule,
    SolicitudesSubgerenteRrhhModule,
    SolicitudesAgenteSeguridadModule,
    ReportesPermisosModule,
    AprobacionesModule,
    NotificacionesModule,
    SaldoMensualModule,
    AuditoriaAsistenciaModule,
  ],
})
export class RecursosHumanosModule {}
