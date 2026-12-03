import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

export class ReporteConsolidadoDto {
  @ApiProperty({
    example: 12,
    description: 'Mes del reporte, entre 1 y 12',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  mes!: number;

  @ApiProperty({
    example: 2026,
    description: 'Año del reporte',
  })
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  anio!: number;
}
