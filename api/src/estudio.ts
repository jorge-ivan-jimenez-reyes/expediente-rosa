// Reglas del estudio que no tocan Valkey: en qué paso va y qué se le acepta a un teléfono.
import type { z } from 'zod';
import type { Estudio } from './esquemas';
import type { Rol } from './sesion';

export type TEstudio = z.infer<typeof Estudio>;
export type TEtapa = NonNullable<TEstudio['etapa']>;
/** Lo que mandó el teléfono y ya no está en el estudio: lo que no se tomó por bueno y la nota de la toma, si patología escribió otra. */
export type Declarado = Partial<Pick<TEstudio, 'resultado' | 'clasificacion' | 'conducta' | 'etapa' | 'nota'>>;
// Lo que el servidor agrega al estudio después (patología y aviso); el teléfono no lo manda.
export type TEstudioGuardado = TEstudio & {
  interpretadoPor?: string; interpretadoEn?: string; cedula?: string; avisadoPor?: string; avisadoEn?: string;
  declarado?: Declarado;
  /** La ficha que nombró el teléfono, si se unió a otra. Con esto se puede deshacer una unión equivocada. */
  fichaOriginal?: string;
};

// Brigada: el papanicolaou se toma en campo y lo interpreta un patólogo después.
// Si el estudio no trae etapa (teléfonos viejos o datos de antes), se deduce al leer.
export function etapaDe(e: Pick<TEstudio, 'tipo' | 'resultado' | 'etapa'>): TEtapa {
  const conResultado = e.resultado === 'normal' || e.resultado === 'anormal';
  // Una imagen con resultado ya se leyó, diga lo que diga el teléfono: en «tomado» nadie podría avisarla.
  if (e.etapa && !(conResultado && e.tipo !== 'papanicolaou' && e.etapa !== 'avisado')) return e.etapa;
  if (conResultado) return 'interpretado';
  return e.tipo === 'papanicolaou' ? 'en-laboratorio' : 'tomado';
}
export const conEtapa = <T extends TEstudio>(e: T): T => ({ ...e, etapa: etapaDe(e) });

/**
 * Lo que se guarda de un estudio que llegó por /sync, según la cuenta que lo sube. No se rechaza
 * nada: el teléfono borra su cola solo si todo entró. Lo que no se acepta queda en `declarado`.
 */
export function ajustarEstudio(rol: Rol, e: TEstudio): TEstudioGuardado {
  const pap = e.tipo === 'papanicolaou';
  if (rol === 'enfermeria' && pap) {
    // El resultado de un papanicolaou lo pone patología, no quien toma la muestra.
    const { resultado, clasificacion, conducta, etapa, nota, ...muestra } = e;
    const guardado = { ...muestra, resultado: 'pendiente', etapa: 'en-laboratorio' } as const;
    const afirma: Declarado = {
      ...(resultado !== 'pendiente' ? { resultado } : {}),
      ...(clasificacion ? { clasificacion } : {}),
      ...(conducta ? { conducta } : {}),
      ...(etapa === 'interpretado' || etapa === 'avisado' ? { etapa } : {}),
    };
    const conNota = nota ? { nota } : {};
    return Object.keys(afirma).length ? { ...guardado, declarado: { ...afirma, ...conNota } } : { ...guardado, ...conNota };
  }
  // Avisar solo se hace en POST /estudios/:id/avisado, y un estudio sin resultado no está interpretado.
  const sinSustento = e.etapa === 'avisado' || (e.etapa === 'interpretado' && e.resultado === 'pendiente');
  if (!sinSustento) return conEtapa(e);
  // Patología reemplaza estos campos al interpretar: la copia conserva lo que decía el teléfono.
  const { clasificacion, conducta, nota } = e, esperaPatologo = pap && e.resultado === 'pendiente';
  return {
    ...e, etapa: etapaDe({ ...e, etapa: undefined }),
    declarado: { etapa: e.etapa, ...(esperaPatologo ? { ...(clasificacion ? { clasificacion } : {}), ...(conducta ? { conducta } : {}), ...(nota ? { nota } : {}) } : {}) },
  };
}
