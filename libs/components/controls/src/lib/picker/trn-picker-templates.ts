import { Directive, TemplateRef, inject } from '@angular/core';

/** How the host draws a picture; the image is the implicit value. It fills the box it is put in. */
@Directive({ selector: 'ng-template[trnPickerImage]' })
export class TrnPickerImageTemplate {
  readonly template = inject<TemplateRef<{ $implicit: unknown }>>(TemplateRef);
}

/** How the host draws a GIF or a category's picture, from its address. It fills its box. */
@Directive({ selector: 'ng-template[trnPickerGif]' })
export class TrnPickerGifTemplate {
  readonly template =
    inject<TemplateRef<{ $implicit: string; alt: string }>>(TemplateRef);
}

/** The host's Add tile. Its control takes part in the Tab order only while `tabbable`. */
@Directive({ selector: 'ng-template[trnPickerAdd]' })
export class TrnPickerAddTemplate {
  readonly template = inject<TemplateRef<{ tabbable: boolean }>>(TemplateRef);
}

/** What the host offers for its stickers as a whole, such as managing them. */
@Directive({ selector: 'ng-template[trnPickerStickerActions]' })
export class TrnPickerStickerActionsTemplate {
  readonly template = inject<TemplateRef<void>>(TemplateRef);
}
