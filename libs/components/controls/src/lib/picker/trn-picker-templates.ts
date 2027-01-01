import { Directive, TemplateRef, inject } from '@angular/core';

/** How the host draws a picture; the image is the implicit value. */
@Directive({ selector: 'ng-template[trnPickerImage]' })
export class TrnPickerImageTemplate {
  readonly template = inject<TemplateRef<{ $implicit: unknown }>>(TemplateRef);
}

/** The host's Add tile. Its control takes part in the Tab order only while `tabbable`. */
@Directive({ selector: 'ng-template[trnPickerAdd]' })
export class TrnPickerAddTemplate {
  readonly template = inject<TemplateRef<{ tabbable: boolean }>>(TemplateRef);
}
