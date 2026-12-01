import { Component, OnInit, Inject, AfterViewInit, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatDialogRef, MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import { MatStepperModule, MatStepper } from '@angular/material/stepper';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule, FormsModule } from '@angular/forms';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTabsModule } from '@angular/material/tabs';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { RepositoryService } from 'src/app/database/repository.service';
import { Dispositivo } from 'src/app/database/entities/financiero/dispositivo.entity';
import { Moneda } from 'src/app/database/entities/financiero/moneda.entity';
import { CajaMoneda } from 'src/app/database/entities/financiero/caja-moneda.entity';
import { MonedaBillete } from 'src/app/database/entities/financiero/moneda-billete.entity';
import { Caja, CajaEstado } from 'src/app/database/entities/financiero/caja.entity';
import { Conteo } from 'src/app/database/entities/financiero/conteo.entity';
import { ConteoDetalle } from 'src/app/database/entities/financiero/conteo-detalle.entity';
import { forkJoin, Observable, of, firstValueFrom } from 'rxjs';
import { catchError, finalize } from 'rxjs/operators';
import { AuthService } from 'src/app/services/auth.service';
import { VentaEstado } from 'src/app/database/entities/ventas/venta.entity';
import { TipoDetalle } from 'src/app/database/entities/compras/pago-detalle.entity';
import { mensajeDeError } from 'src/app/shared/utils/error-message.util';
import { esCajaAbiertaDuplicada, esCajaCerrada } from 'src/app/shared/utils/caja-error.util';

interface MonedaConfig {
  moneda: Moneda;
  billetes: MonedaBillete[];
  predeterminado: boolean;
}

@Component({
  selector: 'app-create-caja-dialog',
  templateUrl: './create-caja-dialog.component.html',
  styleUrls: ['./create-caja-dialog.component.scss'],
  standalone: true,
  imports: [
    CommonModule,
    MatDialogModule,
    MatStepperModule,
    MatButtonModule,
    MatIconModule,
    ReactiveFormsModule,
    FormsModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatProgressSpinnerModule,
    MatTabsModule,
    MatSlideToggleModule,
    MatSnackBarModule
  ]
})
export class CreateCajaDialogComponent implements OnInit, AfterViewInit {
  @ViewChild('stepper') stepper!: MatStepper;

  // Form groups for each step
  cajaInfoForm!: FormGroup;
  conteoInicialForm!: FormGroup;
  conteoCierreForm!: FormGroup;
  dispositivos: Dispositivo[] = [];
  monedasConfig: MonedaConfig[] = [];
  activeCurrency: MonedaConfig | null = null;
  activeCierreCurrency: MonedaConfig | null = null;
  isLinear = true;
  loading = false;
  loadingDeviceInfo = false;
  detectedDispositivoId: number | null = null;
  isViewMode = false;

  // Properties to replace direct function calls in template
  selectedTabIndex = 0;
  selectedCierreTabIndex = 0;
  dispositivoName = '';
  currencyTotals: { [key: number]: number } = {};
  currencyHasValues: { [key: number]: boolean } = {};
  cierreCurrencyTotals: { [key: number]: number } = {};
  cierreCurrencyHasValues: { [key: number]: boolean } = {};
  billeteValues: { [key: number]: number } = {};
  previousTabIndex = 0;

  billeteValuesStore: { [key: string]: number } = {};
  cierreBilleteValuesStore: { [key: string]: number } = {};

  // Conteo resumido: en vez de contar por denominación, se carga un total por
  // moneda. Por defecto RESUMIDO en create (alivia crash de render masivo de
  // form-fields). Se persiste como un ConteoDetalle por moneda con `monto`
  // (cantidad 0, apuntando a un billete portador).
  conteoResumido = true;
  cierreResumido = false;
  resumidoTotals: { [monedaId: number]: number } = {};
  cierreResumidoTotals: { [monedaId: number]: number } = {};

  // Mode of operation
  dialogMode: 'create' | 'conteo' = 'create';
  dialogTitle = 'Abrir nueva caja';

  /**
   * La caja ya estaba CERRADA cuando el diálogo la releyó del backend, y no
   * estamos en modo ajuste. Bloquea el guardado: este flujo crea el `Conteo` y
   * todos sus `ConteoDetalle` ANTES de llamar `updateCaja`, así que sin este
   * corte cada intento de cerrar una caja ya cerrada dejaría un conteo
   * huérfano — y no son inertes: `computeResumenCaja` y `generarRetiroDelCierre`
   * los buscan por FK. Ver D7/B9 del plan.
   */
  cajaYaCerrada = false;
  /** Mensaje en español del bloqueo/rechazo de caja. */
  errorCaja: string | null = null;

  existingCaja: Caja | null = null;
  existingConteo: Conteo | null = null;
  existingConteoCierre: Conteo | null = null;
  conteoDetalles: ConteoDetalle[] = [];
  conteoCierreDetalles: ConteoDetalle[] = [];

  excludeDispositivoId: number | null = null;

  // Cierre summary
  cierreCompleted = false;
  ventasSummary: {
    cantidadVentas: number;
    totalPorFormaPago: { formaPago: string; monedaSimbolo: string; monedaId: number; total: number }[];
    totalPorMoneda: { monedaId: number; monedaSimbolo: string; total: number }[];
    efectivoPorMoneda: { [monedaId: number]: number };
  } | null = null;
  expectedByMoneda: { [monedaId: number]: number } = {};
  differenceByCurrency: { [monedaId: number]: number } = {};

  constructor(
    private dialogRef: MatDialogRef<CreateCajaDialogComponent>,
    @Inject(MAT_DIALOG_DATA) public data: any,
    private formBuilder: FormBuilder,
    private repositoryService: RepositoryService,
    private authService: AuthService,
    private snackBar: MatSnackBar
  ) {
    // Handle dialog data
    if (data) {
      // Check if we're in conteo mode
      if (data.mode === 'conteo') {
        this.dialogMode = 'conteo';
        this.dialogTitle = 'Conteo de caja';
      }

      // Check if we have an excluded dispositivo ID (for preventing multiple cajas per device)
      this.excludeDispositivoId = data.excludeDispositivoId;
    }
  }

  // Lifecycle hooks
  ngOnInit(): void {
    this.initForms();

    if (this.dialogMode === 'conteo' && this.data && this.data.cajaId) {
      // Load existing caja and conteo data. En modo ajuste (caja cerrada que se
      // corrige) los campos quedan editables; en modo conteo normal, solo lectura.
      this.isViewMode = !this.data.ajuste;
      if (this.data.ajuste) this.dialogTitle = 'Ajustar conteo de caja';
      this.loadExistingCajaData(this.data.cajaId);
      void this.cargarAvisoPos(this.data.cajaId);
    } else {
      // Regular flow for creating a new caja
    this.loadDispositivos();
    }
  }

  /**
   * POS integrado: cobros de esta caja sin respuesta o aprobados sin registrar. Se avisa, no se
   * bloquea el cierre (un cobro de Dinelco sólo se anula llamando al proveedor).
   */
  avisoPos = '';
  private async cargarAvisoPos(cajaId: number): Promise<void> {
    try {
      const r = await firstValueFrom(this.repositoryService.posCobrosPendientesCaja(cajaId));
      const xs: any[] = r?.ok ? r.intentos : [];
      if (!xs.length) return;
      const sinResp = xs.filter((x) => x.estado !== 'APROBADO').length;
      const huerf = xs.length - sinResp;
      const partes = [
        sinResp ? `${sinResp} cobro(s) con POS sin respuesta` : '',
        huerf ? `${huerf} cobro(s) aprobado(s) en el POS sin registrar en una venta` : '',
      ].filter(Boolean);
      this.avisoPos = `${partes.join(' y ')}. Resolvelos en Bancos → Cobros con POS: el arqueo no los incluye.`;
    } catch { /* el aviso no bloquea */ }
  }

  ngAfterViewInit(): void {
    // Set up form change listeners
    this.listenForFormChanges();

    // Update properties for initial view
    this.updatePropertiesForTemplate();
  }

  // Public methods
  navigateToNextField(currentIndex: number, currentCurrencyId: number): void {
    // Find the index of this currency in the monedas config
    const currencyIndex = this.monedasConfig.findIndex(config => config.moneda.id === currentCurrencyId);
    if (currencyIndex === -1) return;

    const currentCurrency = this.monedasConfig[currencyIndex];

    // Calculate the next logical index (not the visual position)
    const nextIndex = currentIndex + 1;

    // If there's a next field in the current currency, focus it
    if (nextIndex < currentCurrency.billetes.length) {
      setTimeout(() => {
        // Use a query that gets all inputs for this currency
        const inputs = Array.from(document.querySelectorAll(
          `input[data-currency-id="${currentCurrencyId}"]`
        )) as HTMLInputElement[];

        // Sort inputs by their data-index attribute to match the logical order
        inputs.sort((a, b) => {
          const indexA = parseInt(a.getAttribute('data-index') || '0');
          const indexB = parseInt(b.getAttribute('data-index') || '0');
          return indexA - indexB;
        });

        // Find the input with the next index
        const nextField = inputs.find(input =>
          parseInt(input.getAttribute('data-index') || '0') === nextIndex
        );

        if (nextField) {
          nextField.focus();
          nextField.select(); // Also select the content
        }
      }, 0); // Small timeout to ensure DOM is updated
      return;
    }

    // If this is the last field in the current currency, check if there's a next currency
    const nextCurrencyIndex = currencyIndex + 1;
    if (nextCurrencyIndex < this.monedasConfig.length) {
      // Switch to next tab
      this.onTabChange(nextCurrencyIndex);

      // Wait for tab to render
      setTimeout(() => {
        // Focus the first field in the next currency
        const nextCurrency = this.monedasConfig[nextCurrencyIndex];

        // Get all inputs for the next currency
        const inputs = Array.from(document.querySelectorAll(
          `input[data-currency-id="${nextCurrency.moneda.id}"]`
        )) as HTMLInputElement[];

        // Sort inputs by their data-index attribute
        inputs.sort((a, b) => {
          const indexA = parseInt(a.getAttribute('data-index') || '0');
          const indexB = parseInt(b.getAttribute('data-index') || '0');
          return indexA - indexB;
        });

        // Get the first input (should have data-index="0")
        const firstField = inputs[0];

        if (firstField) {
          firstField.focus();
          firstField.select(); // Also select the content
        }
      }, 100);
      return;
    }

    // If it's the last field of the last currency, click the "Next" button
    if (nextCurrencyIndex >= this.monedasConfig.length) {
      setTimeout(() => {
        const nextButton = document.querySelector('.step-actions button[matStepperNext]') as HTMLButtonElement;
        if (nextButton && !nextButton.disabled) {
          nextButton.click();
        }
      }, 50);
    }
  }

  navigateToNextCierreField(currentIndex: number, currentCurrencyId: number): void {
    // Find the index of this currency in the monedas config
    const currencyIndex = this.monedasConfig.findIndex(config => config.moneda.id === currentCurrencyId);
    if (currencyIndex === -1) return;

    const currentCurrency = this.monedasConfig[currencyIndex];

    // Calculate the next logical index (not the visual position)
    const nextIndex = currentIndex + 1;

    // If there's a next field in the current currency, focus it
    if (nextIndex < currentCurrency.billetes.length) {
      setTimeout(() => {
        // Use a query that gets all inputs for this currency
        const inputs = Array.from(document.querySelectorAll(
          `input[data-currency-id="${currentCurrencyId}"]`
        )) as HTMLInputElement[];

        // Sort inputs by their data-index attribute to match the logical order
        inputs.sort((a, b) => {
          const indexA = parseInt(a.getAttribute('data-index') || '0');
          const indexB = parseInt(b.getAttribute('data-index') || '0');
          return indexA - indexB;
        });

        // Find the input with the next index
        const nextField = inputs.find(input =>
          parseInt(input.getAttribute('data-index') || '0') === nextIndex
        );

        if (nextField) {
          nextField.focus();
          nextField.select(); // Also select the content
        }
      }, 0); // Small timeout to ensure DOM is updated
      return;
    }

    // If this is the last field in the current currency, check if there's a next currency
    const nextCurrencyIndex = currencyIndex + 1;
    if (nextCurrencyIndex < this.monedasConfig.length) {
      // Switch to next tab
      this.onCierreTabChange(nextCurrencyIndex);

      // Wait for tab to render
      setTimeout(() => {
        // Focus the first field in the next currency
        const nextCurrency = this.monedasConfig[nextCurrencyIndex];

        // Get all inputs for the next currency
        const inputs = Array.from(document.querySelectorAll(
          `input[data-currency-id="${nextCurrency.moneda.id}"]`
        )) as HTMLInputElement[];

        // Sort inputs by their data-index attribute
        inputs.sort((a, b) => {
          const indexA = parseInt(a.getAttribute('data-index') || '0');
          const indexB = parseInt(b.getAttribute('data-index') || '0');
          return indexA - indexB;
        });

        // Get the first input (should have data-index="0")
        const firstField = inputs[0];

        if (firstField) {
          firstField.focus();
          firstField.select(); // Also select the content
        }
      }, 100);
      return;
    }

    // If it's the last field of the last currency, click the "Next" button
    if (nextCurrencyIndex >= this.monedasConfig.length) {
      setTimeout(() => {
        const nextButton = document.querySelector('.step-actions button[matStepperNext]') as HTMLButtonElement;
        if (nextButton && !nextButton.disabled) {
          nextButton.click();
        }
      }, 50);
    }
  }

  getSelectedTabIndex(): number {
    if (!this.activeCurrency || !this.monedasConfig.length) return 0;
    const index = this.monedasConfig.findIndex(config =>
      config.moneda.id === this.activeCurrency?.moneda.id
    );
    return index >= 0 ? index : 0;
  }

  hasValueForCurrency(monedaConfig: MonedaConfig): boolean {
    if (!monedaConfig || !monedaConfig.billetes) return false;

    return monedaConfig.billetes.some(billete =>
      billete && billete.id && this.getBilleteValue(billete.id) > 0
    );
  }

  getBilleteValue(billeteId: number): number {
    const controlName = `billete_${billeteId}`;

    // First check if there's a form control for this billete
    const formControl = this.conteoInicialForm.get(controlName);
    if (formControl) {
      const value = formControl.value;
      // If the value exists in the form, use it and also update the store
      if (value !== null && value !== undefined) {
        // Keep the store updated with the latest form value
        this.billeteValuesStore[controlName] = Number(value);
        return Number(value);
      }
    }

    // If not in form or no value, fall back to stored value
    return this.billeteValuesStore[controlName] || 0;
  }

  getCierreBilleteValue(billeteId: number): number {
    const controlName = `cierre_billete_${billeteId}`;

    // First check if there's a form control for this billete
    const formControl = this.conteoCierreForm.get(controlName);
    if (formControl) {
      const value = formControl.value;
      // If the value exists in the form, use it and also update the store
      if (value !== null && value !== undefined) {
        // Keep the store updated with the latest form value
        this.cierreBilleteValuesStore[controlName] = Number(value);
        return Number(value);
      }
    }

    // If not in form or no value, fall back to stored value
    return this.cierreBilleteValuesStore[controlName] || 0;
  }

  initForms(): void {
    this.cajaInfoForm = this.formBuilder.group({
      dispositivoId: ['', Validators.required],
    });

    this.conteoInicialForm = this.formBuilder.group({});
    this.conteoCierreForm = this.formBuilder.group({}); // Initialize the cierre form

    this.initConteoFields();
    this.initConteoCierreFields(); // Initialize cierre fields
    this.listenForFormChanges();
  }

  onTabChange(index: number): void {
    if (index >= 0 && index < this.monedasConfig.length) {
      this.switchCurrency(this.monedasConfig[index]);
      this.selectedTabIndex = index;
    }
  }

  onCierreTabChange(index: number): void {
    if (index >= 0 && index < this.monedasConfig.length) {
      this.switchCierreCurrency(this.monedasConfig[index]);
      this.selectedCierreTabIndex = index;
    }
  }

  switchCurrency(monedaConfig: MonedaConfig): void {
    // Sync form values to store before switching currency
    this.syncFormValuesToStores();

    this.activeCurrency = monedaConfig;
    this.initConteoFields();
  }

  switchCierreCurrency(monedaConfig: MonedaConfig): void {
    // Sync form values to store before switching currency
    this.syncFormValuesToStores();

    this.activeCierreCurrency = monedaConfig;
    this.initConteoCierreFields();
  }

  calculateCurrencyTotal(): number {
    if (!this.activeCurrency || !this.activeCurrency.billetes) return 0;

    let total = 0;
    this.activeCurrency.billetes.forEach(billete => {
      if (!billete || !billete.id) return;

      const value = this.getBilleteValue(billete.id);
      if (value > 0) {
        total += value * billete.valor;
      }
    });

    return total;
  }

  calculateCierreCurrencyTotal(): number {
    if (!this.activeCierreCurrency || !this.activeCierreCurrency.billetes) return 0;

    let total = 0;
    this.activeCierreCurrency.billetes.forEach(billete => {
      if (!billete || !billete.id) return;

      const value = this.getCierreBilleteValue(billete.id);
      if (value > 0) {
        total += value * billete.valor;
      }
    });

    return total;
  }

  getCurrencyTotal(currencyId: number): number {
    // Use the pre-calculated total
    return this.currencyTotals[currencyId] || 0;
  }

  getCierreCurrencyTotal(currencyId: number): number {
    // Use the pre-calculated total
    return this.cierreCurrencyTotals[currencyId] || 0;
  }

  getDifference(currencyId: number): number {
    const cierre = this.cierreCurrencyTotals[currencyId] || 0;
    const apertura = this.currencyTotals[currencyId] || 0;
    return cierre - apertura;
  }

  getDispositivoName(): string {
    const dispositivoId = this.cajaInfoForm.get('dispositivoId')?.value;
    if (!dispositivoId) return 'SIN SELECCIONAR';

    const dispositivo = this.dispositivos.find(d => d.id === dispositivoId);
    return dispositivo ? dispositivo.nombre : 'DESCONOCIDO';
  }

  listenForFormChanges(): void {
    // Subscribe to cajaInfoForm changes to update dispositivo name
    this.cajaInfoForm.valueChanges.subscribe(() => {
      this.updateDispositivoName();
    });

    // Subscribe to conteoInicialForm changes to update totals in real-time
    this.conteoInicialForm.valueChanges.subscribe(() => {
      this.updatePropertiesForTemplate();
    });

    // Subscribe to conteoCierreForm changes to update cierre totals in real-time
    this.conteoCierreForm.valueChanges.subscribe(() => {
      this.updateCierrePropertiesForTemplate();
    });
  }

  // New method to handle input changes directly from billete inputs
  onBilleteInputChange(event: Event, billeteId: number): void {
    const input = event.target as HTMLInputElement;
    const value = input ? Number(input.value) : 0;
    const controlName = `billete_${billeteId}`;

    // Immediately update the billeteValuesStore
    this.billeteValuesStore[controlName] = value;

    // Update the properties for template to refresh totals
    this.updatePropertiesForTemplate();
  }

  // New method to handle input changes directly from cierre billete inputs
  onCierreBilleteInputChange(event: Event, billeteId: number): void {
    const input = event.target as HTMLInputElement;
    const value = input ? Number(input.value) : 0;
    const controlName = `cierre_billete_${billeteId}`;

    // Immediately update the cierreBilleteValuesStore
    this.cierreBilleteValuesStore[controlName] = value;

    // Update the properties for template to refresh totals
    this.updateCierrePropertiesForTemplate();
  }

  // New method to sync all current form values to the stores before any critical operation
  syncFormValuesToStores(): void {
    // Sync conteoInicialForm values
    if (this.conteoInicialForm) {
      Object.keys(this.conteoInicialForm.controls).forEach(controlName => {
        const value = this.conteoInicialForm.get(controlName)?.value;
        if (value !== undefined && value !== null) {
          this.billeteValuesStore[controlName] = value;
        }
      });
    }

    // Sync conteoCierreForm values
    if (this.conteoCierreForm) {
      Object.keys(this.conteoCierreForm.controls).forEach(controlName => {
        const value = this.conteoCierreForm.get(controlName)?.value;
        if (value !== undefined && value !== null) {
          this.cierreBilleteValuesStore[controlName] = value;
        }
      });
    }

    // Update properties for template to ensure totals are current
    this.updatePropertiesForTemplate();
    this.updateCierrePropertiesForTemplate();
  }

  updatePropertiesForTemplate(): void {
    // En modo resumido, el total por moneda es el ingresado directamente.
    if (this.conteoResumido) {
      for (const monedaConfig of this.monedasConfig) {
        const t = Number(this.resumidoTotals[monedaConfig.moneda.id]) || 0;
        this.currencyTotals[monedaConfig.moneda.id] = t;
        this.currencyHasValues[monedaConfig.moneda.id] = t > 0;
      }
      return;
    }
    // Pre-calculate all bill values for better performance
    const billeteValues: { [key: number]: number } = {};

    // Get values for all billetes
    for (const monedaConfig of this.monedasConfig) {
      for (const billete of monedaConfig.billetes) {
        const value = this.getBilleteValue(billete.id);
        billeteValues[billete.id] = value;
      }
    }

    // Calculate totals for each currency
    for (const monedaConfig of this.monedasConfig) {
      let total = 0;
      let hasValues = false;

      for (const billete of monedaConfig.billetes) {
        const cantidad = billeteValues[billete.id] || 0;
        const subtotal = cantidad * billete.valor;
        total += subtotal;

        if (cantidad > 0) {
          hasValues = true;
        }
      }

      this.currencyTotals[monedaConfig.moneda.id] = total;
      this.currencyHasValues[monedaConfig.moneda.id] = hasValues;
    }
  }

  updateCierrePropertiesForTemplate(): void {
    // En modo resumido, el total por moneda es el ingresado directamente.
    if (this.cierreResumido) {
      for (const monedaConfig of this.monedasConfig) {
        const t = Number(this.cierreResumidoTotals[monedaConfig.moneda.id]) || 0;
        this.cierreCurrencyTotals[monedaConfig.moneda.id] = t;
        this.cierreCurrencyHasValues[monedaConfig.moneda.id] = t > 0;
      }
      return;
    }
    // Pre-calculate all bill values for better performance
    const billeteValues: { [key: number]: number } = {};

    // Get values for all billetes
    for (const monedaConfig of this.monedasConfig) {
      for (const billete of monedaConfig.billetes) {
        const value = this.getCierreBilleteValue(billete.id);
        billeteValues[billete.id] = value;
      }
    }

    // Calculate totals for each currency
    for (const monedaConfig of this.monedasConfig) {
      let total = 0;
      let hasValues = false;

      for (const billete of monedaConfig.billetes) {
        const cantidad = billeteValues[billete.id] || 0;
        const subtotal = cantidad * billete.valor;
        total += subtotal;

        if (cantidad > 0) {
          hasValues = true;
        }
      }

      this.cierreCurrencyTotals[monedaConfig.moneda.id] = total;
      this.cierreCurrencyHasValues[monedaConfig.moneda.id] = hasValues;
    }

    this.updateDifferenceCalculation();
  }

  onCancel(): void {
    // UX-1b: con el cierre ya registrado, salir por cualquier botón es cerrar
    // con éxito. Antes SALIR devolvía `undefined` y el llamador (el PdV) lo
    // leía como «no se cerró» aunque la caja ya estuviera CERRADO.
    if (this.cierreCompleted) {
      this.closeFinalDialog();
      return;
    }
    this.dialogRef.close();
  }

  /**
   * UX-1b: el stepper vive bajo `*ngIf="!loading"`, así que el guardado del
   * cierre lo destruye y al volver renace en el paso 0 (CONTEO APERTURA, con
   * SALIR/SIGUIENTE) en vez de mostrar «CAJA CERRADA EXITOSAMENTE». Se lo lleva
   * al último paso (RESUMEN) cuando reaparece.
   */
  private irAlResumenFinal(): void {
    this.isLinear = false;
    setTimeout(() => {
      if (!this.stepper) return;
      this.stepper.selectedIndex = this.stepper.steps.length - 1;
    }, 0);
  }

  closeFinalDialog(): void {
    this.dialogRef.close({ success: true, message: 'CAJA CERRADA CORRECTAMENTE' });
  }

  private navigateToCierreStep(): void {
    if (this.dialogMode !== 'conteo') return;
    if (!this.stepper) return;
    this.isLinear = false;
    setTimeout(() => {
      if (!this.stepper) return;
      // Mark apertura step as completed so SIGUIENTE works from cierre step
      this.stepper.steps.toArray().forEach((step, i) => {
        if (i < 1) {
          step.completed = true;
          step.editable = true;
        }
      });
      // Cierre step is now index 1 (was 2 before removing dispositivo step)
      this.stepper.selectedIndex = 1;
    }, 0);
  }

  private async loadVentasSummary(cajaId: number): Promise<void> {
    try {
      const ventas = await firstValueFrom(this.repositoryService.getVentasByCaja(cajaId));
      const ventasConcluidas = ventas.filter(v => v.estado === VentaEstado.CONCLUIDA);

      const totalPorFormaPagoMap: { [key: string]: { formaPago: string; monedaSimbolo: string; monedaId: number; total: number } } = {};
      const totalPorMonedaMap: { [key: string]: { monedaId: number; monedaSimbolo: string; total: number } } = {};
      const efectivoPorMoneda: { [monedaId: number]: number } = {};

      for (const venta of ventasConcluidas) {
        if (venta.pago && venta.pago.id) {
          const detalles = await firstValueFrom(this.repositoryService.getPagoDetalles(venta.pago.id));
          for (const detalle of detalles) {
            if (!detalle.moneda || !detalle.formaPago) continue;
            const monedaId = detalle.moneda.id;
            const monedaSimbolo = detalle.moneda.simbolo || '';

            if (detalle.tipo === TipoDetalle.PAGO) {
              // Por forma de pago
              const fpKey = `${detalle.formaPago.nombre}_${monedaId}`;
              if (!totalPorFormaPagoMap[fpKey]) {
                totalPorFormaPagoMap[fpKey] = { formaPago: detalle.formaPago.nombre, monedaSimbolo, monedaId, total: 0 };
              }
              totalPorFormaPagoMap[fpKey].total += detalle.valor || 0;

              // Por moneda
              const mKey = `${monedaId}`;
              if (!totalPorMonedaMap[mKey]) {
                totalPorMonedaMap[mKey] = { monedaId, monedaSimbolo, total: 0 };
              }
              totalPorMonedaMap[mKey].total += detalle.valor || 0;

              // Efectivo por moneda (solo formas que movimentan caja)
              if (detalle.formaPago.movimentaCaja) {
                efectivoPorMoneda[monedaId] = (efectivoPorMoneda[monedaId] || 0) + (detalle.valor || 0);
              }
            } else if (detalle.tipo === TipoDetalle.VUELTO) {
              // Restar vueltos del total por moneda y efectivo
              const mKey = `${monedaId}`;
              if (!totalPorMonedaMap[mKey]) {
                totalPorMonedaMap[mKey] = { monedaId, monedaSimbolo, total: 0 };
              }
              totalPorMonedaMap[mKey].total -= detalle.valor || 0;

              if (detalle.formaPago?.movimentaCaja) {
                efectivoPorMoneda[monedaId] = (efectivoPorMoneda[monedaId] || 0) - (detalle.valor || 0);
              }
            }
          }
        }
      }

      this.ventasSummary = {
        cantidadVentas: ventasConcluidas.length,
        totalPorFormaPago: Object.values(totalPorFormaPagoMap),
        totalPorMoneda: Object.values(totalPorMonedaMap),
        efectivoPorMoneda,
      };

      this.updateDifferenceCalculation();
    } catch (error) {
      console.error('Error loading ventas summary:', error);
    }
  }

  updateDifferenceCalculation(): void {
    // Esperado = apertura + ventas en efectivo (movimenta caja)
    // Diferencia = cierre - esperado
    for (const monedaConfig of this.monedasConfig) {
      const monedaId = monedaConfig.moneda.id;
      const apertura = this.currencyTotals[monedaId] || 0;
      const ventasEfectivo = this.ventasSummary?.efectivoPorMoneda[monedaId] || 0;
      this.expectedByMoneda[monedaId] = apertura + ventasEfectivo;
      this.differenceByCurrency[monedaId] = (this.cierreCurrencyTotals[monedaId] || 0) - this.expectedByMoneda[monedaId];
    }
  }

  /**
   * Arma los observables de creación de ConteoDetalle. En modo resumido, una
   * fila por moneda con el total en `monto` (cantidad 0, billete portador). En
   * modo completo, una fila por denominación con cantidad > 0.
   */
  private buildConteoDetalleObservables(
    conteoId: number,
    resumido: boolean,
    resumidoTotals: { [monedaId: number]: number },
    valuesStore: { [key: string]: number },
    prefix: string,
  ): Observable<any>[] {
    const obs: Observable<any>[] = [];
    this.monedasConfig.forEach(monedaConfig => {
      if (resumido) {
        const portador = (monedaConfig.billetes || [])[0];
        const total = Number(resumidoTotals[monedaConfig.moneda.id]) || 0;
        if (portador?.id && total > 0) {
          obs.push(this.repositoryService.createConteoDetalle({
            conteo: { id: conteoId } as Conteo,
            monedaBillete: { id: portador.id } as MonedaBillete,
            cantidad: 0,
            monto: total,
            activo: true,
          } as Partial<ConteoDetalle>));
        }
      } else {
        (monedaConfig.billetes || []).forEach(billete => {
          if (!billete || !billete.id) return;
          const cantidad = valuesStore[`${prefix}${billete.id}`] || 0;
          if (cantidad > 0) {
            obs.push(this.repositoryService.createConteoDetalle({
              conteo: { id: conteoId } as Conteo,
              monedaBillete: { id: billete.id } as MonedaBillete,
              cantidad,
              activo: true,
            } as Partial<ConteoDetalle>));
          }
        });
      }
    });
    return obs;
  }

  onSubmit(): void {
    // La caja ya estaba cerrada al releerla del backend: no se crea NADA (ni el
    // `Conteo` ni sus detalles). Ver `cajaYaCerrada`.
    if (this.cajaYaCerrada) return;

    // Sync all form values to stores before submission
    this.syncFormValuesToStores();

    if (this.cajaInfoForm.invalid || this.conteoInicialForm.invalid) {
      console.log('Form invalid:', {
        cajaInfoFormInvalid: this.cajaInfoForm.invalid,
        conteoInicialFormInvalid: this.conteoInicialForm.invalid
      });
      return;
    }

    // If in conteo mode, update the conteo detalles
    if (this.dialogMode === 'conteo' && this.existingConteo) {
      console.log('Submitting in conteo mode for conteo ID:', this.existingConteo.id);
      this.updateConteoDetalles();
      return;
    }

    // Regular flow for creating a new caja
    console.log('Submitting in create mode');
    this.loading = true;

    const dispositivoId = this.cajaInfoForm.get('dispositivoId')?.value;
    // M6: la revalidación contra el backend va ANTES de crear el `Conteo`, así
    // que el resto del alta pasó a un método async.
    void this.crearCajaConConteoApertura(dispositivoId);
  }

  /**
   * Alta de caja: revalidación + `Conteo` de APERTURA + detalles + `Caja`.
   *
   * **La revalidación va primero (M6).** Antes se creaba el `Conteo` y sus
   * `ConteoDetalle` y recién al final `create-caja` rechazaba con
   * `CAJA_ABIERTA_DUPLICADA` — doble click, otra terminal, la PWA —, y el
   * conteo quedaba huérfano en base, sin caja que lo referencie y sumando
   * ruido a los arqueos. Es el mismo patrón que D7/B9 le puso al **cierre**
   * (`loadExistingCajaData`), que se había quedado sólo con el cierre.
   */
  private async crearCajaConConteoApertura(dispositivoId: number): Promise<void> {
    const cajaAbierta = await this.cajaAbiertaDelDispositivo(dispositivoId);
    if (cajaAbierta) {
      this.loading = false;
      // El nombre de la terminal va en el mensaje porque el alta deja ELEGIR el
      // dispositivo: "esta terminal" podría no ser la que el usuario está usando.
      const terminal = String((cajaAbierta.dispositivo as any)?.nombre || '').trim();
      const msg = `LA TERMINAL ${terminal || `#${(cajaAbierta.dispositivo as any)?.id ?? ''}`} `
        + `YA TIENE UNA CAJA ABIERTA (CAJA #${cajaAbierta.id}). CERRÁ ESA CAJA ANTES DE ABRIR OTRA.`;
      this.snackBar.open(msg, 'CERRAR', { duration: 8000, panelClass: ['error-snackbar'] });
      this.dialogRef.close({ success: false, error: msg });
      return;
    }

    // Step 1: Create conteo inicial first
    const conteoData: Partial<Conteo> = {
      activo: true,
      tipo: 'APERTURA',
      fecha: new Date(),
      observaciones: 'CONTEO INICIAL DE APERTURA DE CAJA'
    };

    this.repositoryService.createConteo(conteoData).subscribe(
      conteo => {
        // Step 2: Create conteo detalles (completo por denominación o resumido
        // con un total por moneda).
        const conteoDetalleObservables: Observable<any>[] = this.buildConteoDetalleObservables(
          conteo.id!, this.conteoResumido, this.resumidoTotals, this.billeteValuesStore, 'billete_',
        );

        // Process all conteo detalles
        forkJoin(conteoDetalleObservables.length > 0 ? conteoDetalleObservables : [of(null)])
          .subscribe(() => {
            // Step 3: Create the caja with the conteo apertura ID
            const cajaData: Partial<Caja> = {
              dispositivo: { id: dispositivoId } as Dispositivo,
              estado: CajaEstado.ABIERTO,
              fechaApertura: new Date(),
              conteoApertura: { id: conteo.id } as Conteo,
              activo: true
              // Note: Usuario will be automatically set by the backend based on the authenticated user
            };

            this.repositoryService.createCaja(cajaData).subscribe(
              caja => {
                this.loading = false;
                this.dialogRef.close({
                  success: true,
                  caja: caja
                });
              },
              error => {
                console.error('Error creating caja:', error);
                this.loading = false;
                // `CAJA_ABIERTA_DUPLICADA`: el índice único parcial (o el guard)
                // rechazó una segunda caja abierta en la misma terminal.
                const msg = this.mensajeErrorCaja(error, 'ERROR AL CREAR CAJA');
                this.snackBar.open(msg, 'CERRAR', { duration: 8000, panelClass: ['error-snackbar'] });
                this.dialogRef.close({ success: false, error: msg });
              }
            );
          }, error => {
            console.error('Error creating conteo detalles:', error);
            this.loading = false;
            this.dialogRef.close({
              success: false,
              error: 'ERROR AL CREAR DETALLES DEL CONTEO'
            });
          });
      },
      error => {
        console.error('Error creating conteo:', error);
        this.loading = false;
        this.dialogRef.close({
          success: false,
          error: 'ERROR AL CREAR CONTEO INICIAL'
        });
      }
    );
  }

  selectAllContent(event: FocusEvent): void {
    const input = event.target as HTMLInputElement;
    if (input) {
      setTimeout(() => {
        input.select();
      }, 0);
    }
  }

  // Private methods
  private loadDispositivos(): void {
    this.loading = true;
    this.repositoryService.getDispositivos().subscribe(
      dispositivos => {
        // Filter to only display active dispositivos with isCaja=true
        this.dispositivos = dispositivos.filter(d => d.activo && d.isCaja);

        // If we have an excluded dispositivo ID, filter it out or mark it as disabled
        if (this.excludeDispositivoId) {
          // Check for open cajas on each dispositivo
          this.checkOpenCajas();
        } else {
          this.loading = false;
          // After loading dispositivos, try to find current device by MAC address
          this.detectCurrentDevice();
          // Load monedas after dispositivos are loaded
          this.loadMonedas();
        }
      },
      error => {
        console.error('Error loading dispositivos:', error);
        this.loading = false;
      }
    );
  }

  private detectCurrentDevice(): void {
    this.loadingDeviceInfo = true;
    const api = (window as any).api;

    const aplicarDispositivo = (id: number | null | undefined): boolean => {
      if (!id) return false;
      const match = this.dispositivos.find(d => d.id === id);
      if (!match) return false;
      this.detectedDispositivoId = match.id;
      this.cajaInfoForm.get('dispositivoId')?.setValue(match.id);
      return true;
    };

    // 1) Prioridad: el dispositivo asignado a esta PC en la configuracion
    //    (app-settings.deviceId). Si esta seteado, no tiene sentido pedir
    //    al usuario que elija otro.
    Promise.resolve(api?.getDeviceId ? api.getDeviceId() : null)
      .then((deviceId: number | null) => {
        if (aplicarDispositivo(deviceId)) {
          this.loadingDeviceInfo = false;
          return undefined;
        }
        // 2) Fallback: deteccion por direccion MAC.
        return api.getSystemMacAddress().then((macAddress: string) => {
          if (macAddress) {
            const matchingDispositivo = this.dispositivos.find(d =>
              d.mac && d.mac.toLowerCase() === macAddress.toLowerCase()
            );
            if (matchingDispositivo) {
              this.detectedDispositivoId = matchingDispositivo.id;
              this.cajaInfoForm.get('dispositivoId')?.setValue(matchingDispositivo.id);
            }
          }
          this.loadingDeviceInfo = false;
        });
      })
      .catch((error: any) => {
        console.error('Error detectando el dispositivo actual:', error);
        this.loadingDeviceInfo = false;
      });
  }

  private loadMonedas(isConteoMode = false, conteoId?: number): void {
    this.loading = true;

    // Reset monedas config
    this.monedasConfig = [];

    // Load all caja monedas to know which currencies are enabled
    this.repositoryService.getCajasMonedas().subscribe(
      cajasMonedas => {
        // Filter active monedas
        const activeCajasMonedas = cajasMonedas.filter(cm => cm.activo);

        // Sort cajasMonedas by orden field to maintain proper display order
        activeCajasMonedas.sort((a, b) => {
          const ordenA = a.orden ? parseInt(a.orden.toString()) : 999;
          const ordenB = b.orden ? parseInt(b.orden.toString()) : 999;
          return ordenA - ordenB;
        });

        if (activeCajasMonedas.length > 0) {
          // For each active moneda, load its billetes
          const observables: Observable<any>[] = [];

          activeCajasMonedas.forEach(cajaMoneda => {
            const observable = new Observable<void>(subscriber => {
              this.repositoryService.getMonedasBilletes().subscribe(
                billetes => {
                  const monedaId = cajaMoneda.moneda.id;
                  const filteredBilletes = billetes.filter(
                    b => b.moneda && b.moneda.id === monedaId && b.activo
                  );

                  // Sort billetes by valor in ascending order
                  filteredBilletes.sort((a, b) => a.valor - b.valor);

                  // Store the currency config
                  this.monedasConfig.push({
                    moneda: cajaMoneda.moneda,
                    billetes: filteredBilletes,
                    predeterminado: cajaMoneda.predeterminado
                  });

                  // Set default currency
                  if (cajaMoneda.predeterminado) {
                    this.activeCurrency = this.monedasConfig[this.monedasConfig.length - 1];
                  }

                  subscriber.next();
                  subscriber.complete();
                },
                error => {
                  console.error(`Error loading billetes for moneda ${cajaMoneda.moneda.denominacion}:`, error);
                  subscriber.error(error);
                }
              );
            });

            observables.push(observable);
          });

          // When all observables complete
          forkJoin(observables)
            .pipe(
              finalize(() => {
                if (!isConteoMode) {
                this.loading = false;
                }
              })
            )
            .subscribe(() => {
              // Ensure monedasConfig is ordered by cajaMoneda.orden
              this.monedasConfig.sort((a, b) => {
                const monedaA = activeCajasMonedas.find(cm => cm.moneda.id === a.moneda.id);
                const monedaB = activeCajasMonedas.find(cm => cm.moneda.id === b.moneda.id);
                const ordenA = monedaA && monedaA.orden ? parseInt(monedaA.orden.toString()) : 999;
                const ordenB = monedaB && monedaB.orden ? parseInt(monedaB.orden.toString()) : 999;
                return ordenA - ordenB;
              });

              // If no predeterminado was found, use the first one
              if (!this.activeCurrency && this.monedasConfig.length > 0) {
                this.activeCurrency = this.monedasConfig[0];
              }

              // If we're in conteo mode and have a conteo ID, load the conteo data before initializing fields
              if (isConteoMode && conteoId) {
                // Don't initialize fields yet - wait for conteo data to be loaded
                this.loadConteoData(conteoId);
              } else {
                // Normal mode - initialize fields and update
              // Diferir initConteoFields y loading=false para evitar render masivo
              // de form-fields en el mismo tick que monta stepper/tabs
              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  if (!this.conteoResumido) {
                    this.initConteoFields();
                  }
                  this.updatePropertiesForTemplate();
                  this.loading = false;
                });
              });
              }
            }, error => {
              console.error('Error loading monedas data:', error);
              this.loading = false;
            });
        } else {
          this.loading = false;
          console.warn('No active monedas found for cajas');
        }
      },
      error => {
        console.error('Error loading cajas monedas:', error);
        this.loading = false;
      }
    );
  }

  private initConteoFields(): void {
    // Si modo resumido, no crear form-fields individuales (alivia crash)
    if (this.conteoResumido) {
      return;
    }
    
    if (!this.activeCurrency || !this.activeCurrency.billetes || this.activeCurrency.billetes.length === 0) {
      return;
    }

    console.log('Initializing conteo fields for currency:', this.activeCurrency.moneda.denominacion);

    // Store current form values before recreating the form
    if (this.conteoInicialForm) {
      Object.keys(this.conteoInicialForm.controls).forEach(controlName => {
        const value = this.conteoInicialForm.get(controlName)?.value;
        if (value !== undefined && value !== null) {
          this.billeteValuesStore[controlName] = value;
          console.log(`Stored value for ${controlName}: ${value}`);
        }
      });
    }

    // Clear the form first by recreating it
    this.conteoInicialForm = this.formBuilder.group({});

    // Ensure billetes are sorted by value in ascending order
    this.activeCurrency.billetes.sort((a, b) => a.valor - b.valor);

    // Before adding fields, log all stored values for debugging
    console.log('Current billeteValuesStore before creating controls:', {...this.billeteValuesStore});

    // Add fields for each denomination
    this.activeCurrency.billetes.forEach(billete => {
      // Check if billete is valid before adding control
      if (billete && billete.id) {
        const controlName = `billete_${billete.id}`;

        // First check for a value in billeteValuesStore
        const storedValue = this.billeteValuesStore[controlName] !== undefined ?
                            this.billeteValuesStore[controlName] : 0;

        console.log(`Setting form control ${controlName} to ${storedValue}`);

        // Fix linter error by using a boolean expression for the disabled state
        const shouldDisable = this.isViewMode && this.existingConteo !== null;

        this.conteoInicialForm.addControl(
          controlName,
          this.formBuilder.control(
            {value: storedValue, disabled: shouldDisable},
            [Validators.min(0), Validators.required]
          )
        );
      }
    });

    this.listenForFormChanges();
  }

  private initConteoCierreFields(): void {
    if (!this.activeCierreCurrency || !this.activeCierreCurrency.billetes || this.activeCierreCurrency.billetes.length === 0) {
      return;
    }

    console.log('Initializing conteo cierre fields for currency:', this.activeCierreCurrency.moneda.denominacion);

    // Store current form values before recreating the form
    if (this.conteoCierreForm) {
      Object.keys(this.conteoCierreForm.controls).forEach(controlName => {
        const value = this.conteoCierreForm.get(controlName)?.value;
        if (value !== undefined && value !== null) {
          this.cierreBilleteValuesStore[controlName] = value;
          console.log(`Stored cierre value for ${controlName}: ${value}`);
        }
      });
    }

    // Clear the form first by recreating it
    this.conteoCierreForm = this.formBuilder.group({});

    // Ensure billetes are sorted by value in ascending order
    this.activeCierreCurrency.billetes.sort((a, b) => a.valor - b.valor);

    // Before adding fields, log all stored values for debugging
    console.log('Current cierreBilleteValuesStore before creating controls:', {...this.cierreBilleteValuesStore});

    // Add fields for each denomination
    this.activeCierreCurrency.billetes.forEach(billete => {
      // Check if billete is valid before adding control
      if (billete && billete.id) {
        const controlName = `cierre_billete_${billete.id}`;

        // First check for a value in cierreBilleteValuesStore
        const storedValue = this.cierreBilleteValuesStore[controlName] !== undefined ?
                          this.cierreBilleteValuesStore[controlName] : 0;

        console.log(`Setting cierre form control ${controlName} to ${storedValue}`);

        // Fix linter error by using a boolean expression for the disabled state
        const shouldDisable = this.isViewMode && this.existingConteoCierre !== null;

        this.conteoCierreForm.addControl(
          controlName,
          this.formBuilder.control(
            {value: storedValue, disabled: shouldDisable},
            [Validators.min(0), Validators.required]
          )
        );
      }
    });

    // Update properties for template after form changes
    this.updateCierrePropertiesForTemplate();
  }

  private updateConteoDetalles(): void {
    // Sync all form values to stores before updating conteo detalles
    this.syncFormValuesToStores();

    if (!this.existingConteo || !this.existingConteo.id) {
      console.error('No conteo to update');
      return;
    }

    this.loading = true;
    console.log('Updating conteo detalles for conteo ID:', this.existingConteo.id);

    const conteoId = this.existingConteo.id;
    const updateObservables: Observable<any>[] = [];

    // Log current state for debugging
    console.log('Current monedasConfig:', this.monedasConfig);
    console.log('Current billeteValuesStore:', this.billeteValuesStore);
    console.log('Current conteoDetalles:', this.conteoDetalles);
    console.log('Current cierreBilleteValuesStore:', this.cierreBilleteValuesStore);

    // For apertura - update existing implementation...
    this.monedasConfig.forEach(monedaConfig => {
      // For each billete
      monedaConfig.billetes.forEach(billete => {
        if (!billete || !billete.id) return;

        const controlName = `billete_${billete.id}`;
        const newCantidad = this.getBilleteValue(billete.id);

        // Find if there's an existing conteo detalle for this billete
        const existingDetalle = this.conteoDetalles.find(
          d => d.monedaBillete && d.monedaBillete.id === billete.id
        );

        if (existingDetalle) {
          // Update existing detalle if the quantity changed
          if (existingDetalle.cantidad !== newCantidad) {
            const updateData: Partial<ConteoDetalle> = {
              cantidad: newCantidad
            };
            updateObservables.push(
              this.repositoryService.updateConteoDetalle(existingDetalle.id!, updateData)
            );
          }
        } else if (newCantidad > 0) {
          // Create new detalle if there's a value
          const newDetalle: Partial<ConteoDetalle> = {
            conteo: { id: conteoId } as Conteo,
            monedaBillete: { id: billete.id } as MonedaBillete,
            cantidad: newCantidad,
      activo: true
    };
          updateObservables.push(
            this.repositoryService.createConteoDetalle(newDetalle)
          );
        }
      });
    });

    // For cierre - create or update conteo cierre and its detalles
    // First create a new conteo for cierre if it doesn't exist
    let cierreObservable: Observable<any>;

    if (this.existingConteoCierre) {
      // If conteo cierre already exists, use it
      cierreObservable = of(this.existingConteoCierre);
    } else {
      // Create a new conteo cierre
      const cierreData: Partial<Conteo> = {
          activo: true,
        tipo: 'CIERRE',
          fecha: new Date(),
        observaciones: 'CONTEO DE CIERRE DE CAJA'
      };
      cierreObservable = this.repositoryService.createConteo(cierreData);
    }

    cierreObservable.subscribe(conteoCierre => {
      const conteoCierreId = conteoCierre.id;

      // Cierre resumido (solo al crear un conteo nuevo): un total por moneda.
      if (this.cierreResumido && !this.existingConteoCierre) {
        const resumidoObs = this.buildConteoDetalleObservables(
          conteoCierreId, true, this.cierreResumidoTotals, this.cierreBilleteValuesStore, 'cierre_billete_',
        );
        updateObservables.push(...resumidoObs);
      } else {
      // Now create or update conteo cierre detalles
            this.monedasConfig.forEach(monedaConfig => {
                monedaConfig.billetes.forEach(billete => {
                  if (!billete || !billete.id) return;

          const controlName = `cierre_billete_${billete.id}`;
          const newCantidad = this.getCierreBilleteValue(billete.id);

          // Find if there's an existing conteo cierre detalle for this billete
          const existingDetalle = this.conteoCierreDetalles.find(
            d => d.monedaBillete && d.monedaBillete.id === billete.id
          );

          if (existingDetalle) {
            // Update existing detalle if the quantity changed
            if (existingDetalle.cantidad !== newCantidad) {
              const updateData: Partial<ConteoDetalle> = {
                cantidad: newCantidad
              };
              updateObservables.push(
                this.repositoryService.updateConteoDetalle(existingDetalle.id!, updateData)
              );
            }
          } else if (newCantidad > 0) {
            // Create new detalle if there's a value
            const newDetalle: Partial<ConteoDetalle> = {
              conteo: { id: conteoCierreId } as Conteo,
                      monedaBillete: { id: billete.id } as MonedaBillete,
              cantidad: newCantidad,
                      activo: true
                    };
            updateObservables.push(
              this.repositoryService.createConteoDetalle(newDetalle)
                    );
                  }
                });
      });
      } // fin del modo completo (cierre)

      // If this is a new conteo cierre, update the caja with the conteo cierre ID
      if (!this.existingConteoCierre && this.existingCaja && this.existingCaja.id) {
        // ⚠️ En modo AJUSTE el `estado` se OMITE del payload a propósito (D7):
        // la caja ya está CERRADO y mandarlo otra vez caería en la regla 1 de
        // `update-caja` («la caja #N ya fue cerrada el …»). Sin `estado`, el
        // update cae en la regla 2, que exige FINANCIERO_CAJA_AJUSTAR — el
        // permiso que el ajustador ya tiene por definición.
        const cajaUpdateData: Partial<Caja> = this.data?.ajuste
          ? {
              conteoCierre: { id: conteoCierreId } as Conteo,
              fechaCierre: new Date(),
            }
          : {
              conteoCierre: { id: conteoCierreId } as Conteo,
              fechaCierre: new Date(),
              estado: CajaEstado.CERRADO
            };
        updateObservables.push(
          this.repositoryService.updateCaja(this.existingCaja.id, cajaUpdateData)
        );
      }

      // Process all updates
      if (updateObservables.length > 0) {
        forkJoin(updateObservables).subscribe(
                () => {
                  this.loading = false;
                  this.cierreCompleted = true;
                  this.irAlResumenFinal();
                  this.imprimirTicketCierre();
                },
          (error: any) => {
            console.error('Error updating conteo detalles:', error);
                  this.loading = false;
                  // Carrera: entre la revalidación de `loadExistingCajaData` y
                  // este guardado, otra terminal pudo cerrar la caja. El
                  // backend responde `CAJA_CERRADA`; acá se traduce, no se
                  // muestra el string crudo (en modo cliente sería un JSON).
                  const msg = this.mensajeErrorCaja(error, 'ERROR AL ACTUALIZAR DETALLES DEL CONTEO');
                  this.snackBar.open(msg, 'CERRAR', { duration: 8000, panelClass: ['error-snackbar'] });
                  this.dialogRef.close({ success: false, error: msg });
                }
              );
            } else {
        // No changes needed
              this.loading = false;
              this.cierreCompleted = true;
              this.irAlResumenFinal();
              this.imprimirTicketCierre();
            }
    }, error => {
      console.error('Error creating conteo cierre:', error);
            this.loading = false;
            this.dialogRef.close({
              success: false,
        error: 'ERROR AL CREAR CONTEO DE CIERRE'
      });
    });
  }

  /**
   * Imprime automáticamente el ticket de cierre de caja tras cerrar la caja.
   * No bloquea el flujo: si no hay impresora o falla, solo muestra un aviso.
   */
  private imprimirTicketCierre(): void {
    const cajaId = this.existingCaja?.id;
    if (!cajaId) return;
    const api = (window as any).api;
    if (!api?.callIpc) return;
    Promise.resolve(api.callIpc('print-cierre-caja', { cajaId }))
      .then((res: any) => {
        if (res?.ok) {
          this.snackBar.open('Ticket de cierre enviado a la impresora', 'CERRAR', { duration: 3000 });
        } else {
          const msg = res?.errors?.[0]?.message || 'No se pudo imprimir el ticket de cierre';
          this.snackBar.open(msg, 'CERRAR', { duration: 4000, panelClass: ['error-snackbar'] });
        }
      })
      .catch((e: any) => {
        console.error('Error imprimiendo ticket de cierre:', e);
      });
  }

  /** ` EL 24/09/2026 14:35`, o vacío si la caja no trae fecha de cierre. */
  private textoFechaCierre(caja: Caja): string {
    const f = caja?.fechaCierre ? new Date(caja.fechaCierre as any) : null;
    if (!f || isNaN(f.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    return ` EL ${p(f.getDate())}/${p(f.getMonth() + 1)}/${f.getFullYear()} ${p(f.getHours())}:${p(f.getMinutes())}`;
  }

  /**
   * Traduce los códigos de error del backend de caja a un mensaje en español.
   *
   * El código viaja en el `message` porque es lo único que sobrevive a los tres
   * transportes (IPC, `/api/rpc`, modo cliente). En modo cliente el texto crudo
   * llega envuelto en `HTTP 500: {"error":"…"}`, así que NO se muestra tal cual.
   */
  private mensajeErrorCaja(error: any, fallback: string): string {
    // La detección vive en `caja-error.util` (fuente única desktop + PWA); acá
    // se especializan los textos: en este diálogo lo importante es que el
    // cierre NO se registró, y el resto de la pantalla habla en MAYÚSCULAS.
    if (esCajaCerrada(error)) {
      return 'ESTA CAJA YA FUE CERRADA POR OTRO USUARIO O TERMINAL. NO SE REGISTRÓ EL CIERRE.';
    }
    if (esCajaAbiertaDuplicada(error)) {
      return 'YA HAY UNA CAJA ABIERTA EN ESTA TERMINAL. CERRÁ ESA CAJA ANTES DE ABRIR OTRA.';
    }
    return mensajeDeError(error, fallback);
  }

  /**
   * ¿Este dispositivo ya tiene una caja `ABIERTO`? (M6)
   *
   * Se lee del backend, no del snapshot de la lista: la caja pudo abrirse en
   * otra terminal o en la PWA hace dos segundos. **Fail-open a propósito**: si
   * la consulta falla (en modo cliente `getCajasAbiertas` todavía no tiene
   * impl HTTP) se sigue con el alta y decide el índice único parcial, que es el
   * control primario del invariante. Lo que este chequeo evita es el `Conteo`
   * huérfano en el caso frecuente, no la carrera.
   */
  private async cajaAbiertaDelDispositivo(dispositivoId: number | null | undefined): Promise<Caja | null> {
    const id = Number(dispositivoId) || 0;
    if (!id) return null;
    try {
      const abiertas = (await firstValueFrom(this.repositoryService.getCajasAbiertas())) || [];
      return abiertas.find((c: any) => Number(c?.dispositivo?.id) === id) || null;
    } catch (e) {
      console.warn('[create-caja] no se pudo revalidar si la terminal ya tiene caja abierta:', e);
      return null;
    }
  }

  private loadExistingCajaData(cajaId: number): void {
    this.loading = true;
    console.log(`Loading caja data for cajaId: ${cajaId}`);

    // Get the caja details
    this.repositoryService.getCaja(cajaId).subscribe(
      (caja: Caja) => {
        console.log('Caja loaded:', caja);
        this.existingCaja = caja;

        // Revalidación contra el BACKEND (D7/B9). El objeto que llegó por
        // MAT_DIALOG_DATA / por la lista es un snapshot: otra terminal o la PWA
        // pueden haber cerrado la caja mientras tanto. Si ya está cerrada y no
        // venimos a ajustarla, se corta ACÁ — antes de crear ningún `Conteo`.
        // M8: el criterio es `!== ABIERTO`, no `=== CERRADO`. Una caja
        // `CANCELADO` tampoco se cierra, y el backend la rechaza igual; el
        // texto sí se diferencia, porque «YA FUE CERRADA» para una caja
        // cancelada manda a buscar un cierre que nunca existió.
        if (caja && caja.estado !== CajaEstado.ABIERTO && !this.data?.ajuste) {
          this.cajaYaCerrada = true;
          this.errorCaja = caja.estado === CajaEstado.CERRADO
            ? `LA CAJA #${caja.id} YA FUE CERRADA${this.textoFechaCierre(caja)}. `
              + 'NO SE PUEDE VOLVER A CERRAR. SI NECESITÁS CORREGIR EL CONTEO, USÁ AJUSTAR CONTEO.'
            : `LA CAJA #${caja.id} NO ESTÁ ABIERTA (${caja.estado}). NO SE PUEDE REGISTRAR SU CIERRE.`;
        }

        // Load dispositivos first to ensure the dispositivo can be selected
        this.repositoryService.getDispositivos().subscribe(
          dispositivos => {
            // Filter to only display active dispositivos with isCaja=true
            this.dispositivos = dispositivos.filter(d => d.activo && d.isCaja);

            // Set the dispositivo in the form
            if (caja.dispositivo && caja.dispositivo.id) {
              this.cajaInfoForm.get('dispositivoId')?.setValue(caja.dispositivo.id);
              this.dispositivoName = caja.dispositivo.nombre;
              this.cajaInfoForm.disable(); // Disable editing of dispositivo in conteo mode
            }

            // Now load monedas and then conteo data
            this.loadMonedas(true, caja.conteoApertura?.id);

            // Also load conteo cierre data if it exists
            if (caja.conteoCierre && caja.conteoCierre.id) {
              this.loadConteoCierreData(caja.conteoCierre.id);
            } else {
              // Initialize with default cierre currency
              setTimeout(() => {
                if (this.monedasConfig.length > 0) {
                  this.activeCierreCurrency = this.monedasConfig[0];
                  this.initConteoCierreFields();
                }
                this.navigateToCierreStep();
              }, 1000);
            }

            // Load ventas summary for cierre resumen
            this.loadVentasSummary(cajaId);
      },
      error => {
            console.error('Error loading dispositivos:', error);
        this.loading = false;
          }
        );
      },
      (error: any) => {
        console.error('Error loading caja:', error);
        this.loading = false;
      }
    );
  }

  private loadConteoData(conteoId: number): void {
    if (!conteoId) {
      console.error('No conteo ID provided');
      this.loading = false;
      return;
    }

    console.log(`Loading conteo data for conteoId: ${conteoId}`);
    this.loading = true;

    // Get the conteo details
    this.repositoryService.getConteo(conteoId).subscribe(
      (conteo: Conteo) => {
        console.log('Conteo loaded:', conteo);
        this.existingConteo = conteo;

        // Get the conteo detalles
        this.repositoryService.getConteoDetalles(conteoId).subscribe(
          (detalles: ConteoDetalle[]) => {
            console.log('Conteo detalles loaded:', detalles);
            this.conteoDetalles = detalles;

            // Detectar modo resumido: esos detalles guardan el total por moneda en
            // `monto` (cantidad 0, billete portador). Antes solo se leía `cantidad`,
            // así que un conteo resumido cargaba 0 y no figuraba la apertura.
            const esResumido = detalles.some((d: any) => Number(d.monto) > 0);
            if (esResumido) {
              this.conteoResumido = true;
              this.resumidoTotals = {};
              detalles.forEach((d: any) => {
                const monedaId = d.monedaBillete?.moneda?.id;
                if (monedaId != null && Number(d.monto) > 0) {
                  this.resumidoTotals[monedaId] = (this.resumidoTotals[monedaId] || 0) + Number(d.monto);
                }
              });
            } else {
              // Modo completo: valores por denominación.
              this.conteoDetalles.forEach(detalle => {
                if (detalle.monedaBillete && detalle.monedaBillete.id) {
                  const controlName = `billete_${detalle.monedaBillete.id}`;
                  this.billeteValuesStore[controlName] = detalle.cantidad;
                }
              });
            }

            console.log('All billete values loaded to store:', {...this.billeteValuesStore});

            // Now that we have all the data, initialize the form for the active currency
            if (this.activeCurrency) {
              this.initConteoFields();
            }

            // Update template properties after initialization
            this.updatePropertiesForTemplate();

            this.loading = false;
          },
          (error: any) => {
            console.error('Error loading conteo detalles:', error);
            this.loading = false;
          }
        );
      },
      (error: any) => {
        console.error('Error loading conteo:', error);
        this.loading = false;
      }
    );
  }

  private updateDispositivoName(): void {
    this.dispositivoName = this.getDispositivoName();
  }

  /**
   * Load conteo cierre data
   */
  private loadConteoCierreData(conteoCierreId: number): void {
    if (!conteoCierreId) {
      console.error('No conteo cierre ID provided');
      return;
    }

    console.log(`Loading conteo cierre data for conteoCierreId: ${conteoCierreId}`);

    // Get the conteo cierre details
    this.repositoryService.getConteo(conteoCierreId).subscribe(
      (conteo: Conteo) => {
        console.log('Conteo cierre loaded:', conteo);
        this.existingConteoCierre = conteo;

        // Get the conteo cierre detalles
        this.repositoryService.getConteoDetalles(conteoCierreId).subscribe(
          (detalles: ConteoDetalle[]) => {
            console.log('Conteo cierre detalles loaded:', detalles);
            this.conteoCierreDetalles = detalles;

            // Igual que en apertura: soportar conteo de cierre resumido (total en
            // `monto`). Antes solo se leía `cantidad`, así que el cierre real
            // resumido cargaba 0 y no figuraba en el diálogo.
            const esResumido = detalles.some((d: any) => Number(d.monto) > 0);
            if (esResumido) {
              this.cierreResumido = true;
              this.cierreResumidoTotals = {};
              detalles.forEach((d: any) => {
                const monedaId = d.monedaBillete?.moneda?.id;
                if (monedaId != null && Number(d.monto) > 0) {
                  this.cierreResumidoTotals[monedaId] = (this.cierreResumidoTotals[monedaId] || 0) + Number(d.monto);
                }
              });
            } else {
              // Modo completo: valores por denominación.
              this.conteoCierreDetalles.forEach(detalle => {
                if (detalle.monedaBillete && detalle.monedaBillete.id) {
                  const controlName = `cierre_billete_${detalle.monedaBillete.id}`;
                  this.cierreBilleteValuesStore[controlName] = detalle.cantidad;
                }
              });
            }

            console.log('All cierre billete values loaded to store:', {...this.cierreBilleteValuesStore});

            // Now that we have all the data, initialize the form for the active cierre currency
            if (this.monedasConfig.length > 0) {
              this.activeCierreCurrency = this.monedasConfig[0]; // Start with first currency
              this.initConteoCierreFields();
            }

            // Update template properties
            this.updateCierrePropertiesForTemplate();
          },
          (error: any) => {
            console.error('Error loading conteo cierre detalles:', error);
          }
        );
      },
      (error: any) => {
        console.error('Error loading conteo cierre:', error);
      }
    );
  }

  // Add a method to check for open cajas for each dispositivo
  private checkOpenCajas(): void {
    // Get all cajas to check for open ones
    this.repositoryService.getCajas().subscribe(
      cajas => {
        // Filter cajas by estado = ABIERTO and filter by dispositivo
        const openCajas = cajas.filter(caja => caja.estado === 'ABIERTO');

        // Create a map of dispositivo IDs with open cajas
        const openDispositivoIds = new Set(openCajas.map(caja =>
          caja.dispositivo?.id).filter(id => id !== undefined));

        // Include the excluded dispositivo ID if provided
        if (this.excludeDispositivoId && !openDispositivoIds.has(this.excludeDispositivoId)) {
          openDispositivoIds.add(this.excludeDispositivoId);
        }

        // Filter out dispositivos that already have open cajas
        this.dispositivos = this.dispositivos.filter(dispositivo =>
          !openDispositivoIds.has(dispositivo.id));

        this.loading = false;

        // After filtering dispositivos, try to find current device by MAC address
        this.detectCurrentDevice();

        // Load monedas after dispositivos are loaded
        this.loadMonedas();
      },
      error => {
        console.error('Error checking open cajas:', error);
        this.loading = false;

        // Even in case of error, continue loading
        this.detectCurrentDevice();
        this.loadMonedas();
      }
    );
  }
}
