import { Pipe, PipeTransform } from '@angular/core';
import { t } from './i18n';

/** `{{ 'clave' | t }}` / `{{ 'clave' | t:{ n: 5 } }}`. Impuro: cambia con el idioma del tótem. */
@Pipe({ name: 't', standalone: true, pure: false })
export class TPipe implements PipeTransform {
  transform(clave: string, vars?: Record<string, string | number>): string {
    return t(clave, vars || {});
  }
}
