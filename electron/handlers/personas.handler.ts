import { ipcMain, IpcMainInvokeEvent } from 'electron';
import { DataSource } from 'typeorm';
import { Persona } from '../../src/app/database/entities/personas/persona.entity';
import { Usuario } from '../../src/app/database/entities/personas/usuario.entity';
import { Role } from '../../src/app/database/entities/personas/role.entity';
import { UsuarioRole } from '../../src/app/database/entities/personas/usuario-role.entity';
import { TipoCliente } from '../../src/app/database/entities/personas/tipo-cliente.entity';
import { Cliente } from '../../src/app/database/entities/personas/cliente.entity';
import { Convenio } from '../../src/app/database/entities/personas/convenio.entity';
import { setEntityUserTracking } from '../utils/entity.utils'; // Import the utility function
import { hashPassword, verifyPassword } from '../utils/password.utils';
import { ensurePermission, getEffectiveUser } from '../utils/auth.utils';
import { comprometidoEnLiquidacion, creditoDisponibleCliente, reservadoWebPorClientes } from '../utils/credito-tienda.utils';

export function registerPersonasHandlers(dataSource: DataSource, getCurrentUser: () => Usuario | null) {

  // --- Persona Handlers ---
  ipcMain.handle('get-personas', async () => {
    try {
      const personaRepository = dataSource.getRepository(Persona);
      return await personaRepository.find({
        order: { nombre: 'ASC' }
      });
    } catch (error) {
      console.error('Error getting personas:', error);
      throw error;
    }
  });

  ipcMain.handle('get-persona', async (_event: any, personaId: number) => {
    try {
      const personaRepository = dataSource.getRepository(Persona);
      return await personaRepository.findOneBy({ id: personaId });
    } catch (error) {
      console.error('Error getting persona:', error);
      throw error;
    }
  });

  ipcMain.handle('create-persona', async (_event: any, personaData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'PERSONAS_GESTIONAR');
      const personaRepository = dataSource.getRepository(Persona);
      const currentUser = getCurrentUser();

      const persona = personaRepository.create({
        nombre: personaData.nombre,
        apellido: personaData.apellido ?? null,
        email: personaData.email ?? null,
        telefono: personaData.telefono,
        direccion: personaData.direccion,
        fechaNacimiento: personaData.fechaNacimiento ?? null,
        sexo: personaData.sexo ?? null,
        estadoCivil: personaData.estadoCivil ?? null,
        tipoDocumento: personaData.tipoDocumento,
        documento: personaData.documento,
        tipoPersona: personaData.tipoPersona,
        activo: personaData.activo !== undefined ? personaData.activo : true,
        imageUrl: personaData.imageUrl
      });

      await setEntityUserTracking(dataSource, persona, currentUser?.id, false);
      const savedPersona = await personaRepository.save(persona);
      return savedPersona;
    } catch (error) {
      console.error('Error creating persona:', error);
      throw error;
    }
  });

  ipcMain.handle('update-persona', async (_event: any, personaId: number, personaData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'PERSONAS_GESTIONAR');
      const personaRepository = dataSource.getRepository(Persona);
      const currentUser = getCurrentUser();
      const persona = await personaRepository.findOne({
        where: { id: personaId },
        relations: ['createdBy', 'updatedBy'] // Load relations if needed for tracking or display
      });

      if (!persona) {
        return { success: false, message: 'No persona found with that ID' };
      }

      // Update fields selectively
      if (personaData.nombre !== undefined) persona.nombre = personaData.nombre;
      if (personaData.apellido !== undefined) persona.apellido = personaData.apellido ?? undefined;
      if (personaData.email !== undefined) persona.email = personaData.email ?? undefined;
      if (personaData.telefono !== undefined) persona.telefono = personaData.telefono;
      if (personaData.direccion !== undefined) persona.direccion = personaData.direccion;
      if (personaData.fechaNacimiento !== undefined) persona.fechaNacimiento = personaData.fechaNacimiento ?? undefined;
      if (personaData.sexo !== undefined) persona.sexo = personaData.sexo ?? undefined;
      if (personaData.estadoCivil !== undefined) persona.estadoCivil = personaData.estadoCivil ?? undefined;
      if (personaData.tipoDocumento !== undefined) persona.tipoDocumento = personaData.tipoDocumento;
      if (personaData.documento !== undefined) persona.documento = personaData.documento;
      if (personaData.tipoPersona !== undefined) persona.tipoPersona = personaData.tipoPersona;
      if (personaData.activo !== undefined) persona.activo = personaData.activo;
      if (personaData.imageUrl !== undefined) persona.imageUrl = personaData.imageUrl;

      await setEntityUserTracking(dataSource, persona, currentUser?.id, true);
      const savedPersona = await personaRepository.save(persona);
      return { success: true, persona: savedPersona };
    } catch (error) {
      console.error('Error updating persona:', error);
      throw error;
    }
  });

  ipcMain.handle('delete-persona', async (_event: any, personaId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'PERSONAS_GESTIONAR');
      const personaRepository = dataSource.getRepository(Persona);
      const currentUser = getCurrentUser();
      const persona = await personaRepository.findOne({
        where: { id: personaId },
        relations: ['createdBy', 'updatedBy'] // Load relations if needed
      });

      if (!persona) {
        return { success: false, message: 'No persona found with that ID' };
      }

      persona.activo = false;
      await setEntityUserTracking(dataSource, persona, currentUser?.id, true);
      await personaRepository.save(persona);
      return { success: true };
    } catch (error) {
      console.error('Error deleting persona:', error);
      throw error;
    }
  });

  // --- Usuario Handlers ---
  ipcMain.handle('get-usuarios', async () => {
    try {
      const usuarioRepository = dataSource.getRepository(Usuario);
      return await usuarioRepository.find({
        relations: ['persona'],
        order: { nickname: 'ASC' }
      });
    } catch (error) {
      console.error('Error getting usuarios:', error);
      throw error;
    }
  });

  ipcMain.handle('get-usuario', async (_event: any, usuarioId: number) => {
    try {
      const usuarioRepository = dataSource.getRepository(Usuario);
      return await usuarioRepository.findOne({
        where: { id: usuarioId },
        relations: ['persona']
      });
    } catch (error) {
      console.error('Error getting usuario:', error);
      throw error;
    }
  });

  ipcMain.handle('create-usuario', async (_event: any, usuarioData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'USUARIOS_GESTIONAR');
      const usuarioRepository = dataSource.getRepository(Usuario);
      const personaRepository = dataSource.getRepository(Persona);
      const currentUser = getCurrentUser();

      const nicknameExists = await usuarioRepository.findOne({ where: { nickname: usuarioData.nickname } });
      if (nicknameExists) {
        return {
          success: false,
          message: 'El nombre de usuario ya está en uso. Por favor, elija otro.'
        };
      }

      let persona: Persona | null = null;
      if (usuarioData.persona_id != null) {
         persona = await personaRepository.findOneBy({ id: usuarioData.persona_id });
         if (!persona) {
           return { success: false, message: 'Persona no encontrada' };
         }
      }

      const plainPassword = usuarioData.password || "123";
      const usuario = usuarioRepository.create({
        persona: persona, // Assign the potentially null persona object
        nickname: usuarioData.nickname,
        password: await hashPassword(plainPassword),
        activo: usuarioData.activo !== undefined ? usuarioData.activo : true,
        // Cuando se crea con password temporal (alta rápida), el frontend manda
        // este flag en true para que el primer login obligue a cambiarla.
        mustChangePassword: usuarioData.mustChangePassword === true,
      });

      // Set tracking before saving
      await setEntityUserTracking(dataSource, usuario, currentUser?.id, false);

      const savedUsuario = await usuarioRepository.save(usuario);

      // Fetch the complete usuario with relations to return
      const completeUsuario = await usuarioRepository.findOne({
        where: { id: savedUsuario.id },
        relations: ['persona', 'createdBy', 'updatedBy'] // Include tracking relations if needed
      });

      return {
        success: true,
        usuario: completeUsuario
      };
    } catch (error) {
      console.error('Error creating usuario:', error);
      return {
        success: false,
        message: 'Error al crear usuario: ' + (error instanceof Error ? error.message : String(error))
      };
    }
  });


  ipcMain.handle('update-usuario', async (_event: any, usuarioId: number, usuarioData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'USUARIOS_GESTIONAR');
      const usuarioRepository = dataSource.getRepository(Usuario);
      const personaRepository = dataSource.getRepository(Persona);
      const currentUser = getCurrentUser();

      const usuario = await usuarioRepository.findOne({
        where: { id: usuarioId },
        relations: ['persona', 'createdBy', 'updatedBy'] // Load relations
      });

      if (!usuario) {
        return { success: false, message: 'No usuario found with that ID' };
      }

      // Check nickname uniqueness if changed
      if (usuarioData.nickname !== undefined && usuarioData.nickname.toUpperCase() !== usuario.nickname.toUpperCase()) {
        const existingUsuario = await usuarioRepository
            .createQueryBuilder('usuario')
            .where('LOWER(usuario.nickname) = LOWER(:nickname)', { nickname: usuarioData.nickname })
            .andWhere('usuario.id != :id', { id: usuarioId })
            .getOne();
        if (existingUsuario) {
          return {
            success: false,
            message: 'El nombre de usuario ya está en uso. Por favor, elija otro.'
          };
        }
         usuario.nickname = usuarioData.nickname;
      }

      // Update persona if ID provided
      if (usuarioData.persona_id !== undefined) {
        if (usuarioData.persona_id === null) {
            usuario.persona = null; // Allow unsetting the persona
        } else {
            const persona = await personaRepository.findOneBy({ id: usuarioData.persona_id });
            if (!persona) {
              return { success: false, message: 'Persona not found' };
            }
            usuario.persona = persona;
        }
      }

      // Update other fields
      //
      // ⚠️ La entidad se cargó SIN la columna `password` (`select: false`), así
      // que acá `usuario.password` vale `undefined` salvo que el payload traiga
      // una nueva. TypeORM ignora las propiedades `undefined` al calcular el
      // diff del UPDATE, así que el hash existente NO se pisa ni se borra —
      // está cubierto por el assert 5b de `npm run test:sin-fuga-datos`. Si
      // algún día hace falta forzarlo, el camino es `repo.update(id, {...})`
      // sin la columna, nunca setear `usuario.password = ''`.
      if (usuarioData.password !== undefined && usuarioData.password !== '') {
        usuario.password = await hashPassword(usuarioData.password);
      }
      if (usuarioData.activo !== undefined) usuario.activo = usuarioData.activo;
      // Reset de password (admin): el frontend manda mustChangePassword=true para
      // que el usuario cambie la temporal en su próximo login.
      if (usuarioData.mustChangePassword !== undefined) {
        usuario.mustChangePassword = usuarioData.mustChangePassword === true;
      }

      await setEntityUserTracking(dataSource, usuario, currentUser?.id, true);
      const updatedUsuario = await usuarioRepository.save(usuario);

      // `save()` devuelve LA MISMA instancia, así que si el payload trajo una
      // contraseña nueva la respuesta llevaría el hash recién generado — justo el
      // camino del reset administrativo, y el hash es de OTRO usuario. En modo
      // `client` eso cruza la LAN por `/api/rpc`. El resto del contrato no cambia.
      const { password: _hash, ...sinHash } = updatedUsuario as any;
      return { success: true, usuario: sinHash };
    } catch (error) {
      console.error('Error updating usuario:', error);
      return {
        success: false,
        message: 'Error al actualizar usuario: ' + (error instanceof Error ? error.message : String(error))
      };
    }
  });

  /**
   * P0-3: cambio de password de un usuario. Verifica la password actual
   * (excepto cuando el usuario tiene `mustChangePassword=true`, donde
   * solo se exige saber la default — pero igual la pedimos para que
   * sea explicito y no quede un endpoint de set-arbitrary-password).
   * Setea `mustChangePassword=false` tras el cambio.
   *
   * Authoritative: el usuarioId DEBE coincidir con el currentUser. No
   * permitimos cambiar la password de otro usuario por este endpoint —
   * para eso esta el flujo administrativo update-usuario.
   */
  ipcMain.handle('change-password', async (
    _event: any,
    payload: { usuarioId: number; currentPassword: string; newPassword: string }
  ) => {
    try {
      if (!payload || typeof payload.usuarioId !== 'number') {
        return { success: false, message: 'PAYLOAD INVALIDO' };
      }
      if (!payload.currentPassword || !payload.newPassword) {
        return { success: false, message: 'PASSWORD REQUERIDA' };
      }
      if (payload.newPassword.length < 6) {
        return { success: false, message: 'LA NUEVA PASSWORD DEBE TENER AL MENOS 6 CARACTERES' };
      }
      if (payload.newPassword === payload.currentPassword) {
        return { success: false, message: 'LA NUEVA PASSWORD DEBE SER DISTINTA A LA ACTUAL' };
      }

      // Usuario EFECTIVO: el del JWT si la llamada vino por /api/rpc, el de la
      // consola si es IPC local. Con `getCurrentUser()` directo, por HTTP se
      // comparaba contra quien estuviera logueado en la consola del servidor:
      // nadie podía cambiar su contraseña desde un cliente, la PWA o /admin, ni
      // siquiera el cambio forzado del primer ingreso.
      const currentUser = getEffectiveUser(getCurrentUser);
      if (!currentUser || currentUser.id !== payload.usuarioId) {
        return { success: false, message: 'NO AUTORIZADO' };
      }

      const usuarioRepository = dataSource.getRepository(Usuario);
      // `Usuario.password` es `select: false`: hay que pedir el hash explícito
      // para poder verificar la contraseña actual.
      const usuario = await usuarioRepository
        .createQueryBuilder('usuario')
        .addSelect('usuario.password')
        .where('usuario.id = :id', { id: payload.usuarioId })
        .getOne();
      if (!usuario || !usuario.activo) {
        return { success: false, message: 'USUARIO NO ENCONTRADO O INACTIVO' };
      }

      const ok = await verifyPassword(payload.currentPassword, usuario.password);
      if (!ok) {
        return { success: false, message: 'CONTRASEÑA ACTUAL INCORRECTA' };
      }

      usuario.password = await hashPassword(payload.newPassword);
      usuario.mustChangePassword = false;
      await setEntityUserTracking(dataSource, usuario, currentUser.id, true);
      const updated = await usuarioRepository.save(usuario);

      // Reflejar el cambio en el usuario en memoria del main process para que el
      // gate de must-change-password (auth.utils) se levante sin re-login.
      (currentUser as any).mustChangePassword = false;

      return { success: true, usuario: { ...updated, password: undefined } };
    } catch (error) {
      console.error('change-password error:', error);
      return {
        success: false,
        message: 'ERROR INTERNO AL CAMBIAR LA CONTRASEÑA',
      };
    }
  });

  ipcMain.handle('delete-usuario', async (_event: any, usuarioId: number) => {
    try {
        await ensurePermission(dataSource, getCurrentUser, 'USUARIOS_GESTIONAR');
        const usuarioRepository = dataSource.getRepository(Usuario);
        const currentUser = getCurrentUser();
        const usuario = await usuarioRepository.findOneBy({ id: usuarioId });

        if (!usuario) {
            return { success: false, message: 'No usuario found with that ID' };
        }

        usuario.activo = false;
        await setEntityUserTracking(dataSource, usuario, currentUser?.id, true); // Track the deactivation
        await usuarioRepository.save(usuario);

        return { success: true };
    } catch (error) {
        console.error('Error deleting usuario:', error);
        throw error;
    }
});


  ipcMain.handle('get-usuarios-paginated', async (_event: IpcMainInvokeEvent, page: number, pageSize: number, filters: any = {}) => {
    try {
      const usuarioRepository = dataSource.getRepository(Usuario);
      const queryBuilder = usuarioRepository.createQueryBuilder('usuario')
        .leftJoinAndSelect('usuario.persona', 'persona');

      // Apply filters
      if (filters.nickname) {
        queryBuilder.andWhere("LOWER(usuario.nickname) LIKE LOWER(:nickname)", { nickname: `%${filters.nickname}%` });
      }
      if (filters.nombrePersona) {
        queryBuilder.andWhere("LOWER(persona.nombre) LIKE LOWER(:nombre)", { nombre: `%${filters.nombrePersona}%` });
      }
      if (filters.activo !== undefined && filters.activo !== null && filters.activo !== '') {
        const activoValue = String(filters.activo).toLowerCase() === 'true';
        queryBuilder.andWhere('usuario.activo = :activo', { activo: activoValue });
      }

      const total = await queryBuilder.getCount();
      const items = await queryBuilder
        .orderBy('usuario.nickname', 'ASC')
        .skip(page * pageSize)
        .take(pageSize)
        .getMany();

      return { items, total };
    } catch (error) {
      console.error('Error getting paginated usuarios:', error);
      throw error;
    }
  });

  // --- Role Handlers ---
  ipcMain.handle('get-roles', async () => {
    try {
      const roleRepository = dataSource.getRepository(Role);
      return await roleRepository.find({ order: { descripcion: 'ASC' } });
    } catch (error) {
      console.error('Error getting roles:', error);
      throw error;
    }
  });

  ipcMain.handle('get-role', async (_event: any, roleId: number) => {
    try {
      const roleRepository = dataSource.getRepository(Role);
      return await roleRepository.findOneBy({ id: roleId });
    } catch (error) {
      console.error('Error getting role:', error);
      throw error;
    }
  });

  ipcMain.handle('create-role', async (_event: any, roleData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'USUARIOS_GESTIONAR');
      const roleRepository = dataSource.getRepository(Role);
      const currentUser = getCurrentUser();
      const role = roleRepository.create({
        descripcion: roleData.descripcion,
        activo: roleData.activo !== undefined ? roleData.activo : true
      });
      await setEntityUserTracking(dataSource, role, currentUser?.id, false);
      const savedRole = await roleRepository.save(role);
      return savedRole;
    } catch (error) {
      console.error('Error creating role:', error);
      throw error;
    }
  });

  ipcMain.handle('update-role', async (_event: any, roleId: number, roleData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'USUARIOS_GESTIONAR');
      const roleRepository = dataSource.getRepository(Role);
      const currentUser = getCurrentUser();
      const role = await roleRepository.findOneBy({ id: roleId });

      if (!role) {
          return { success: false, message: 'No role found with that ID' };
      }

      role.descripcion = roleData.descripcion;
      if (roleData.activo !== undefined) {
          role.activo = roleData.activo;
      }

      await setEntityUserTracking(dataSource, role, currentUser?.id, true);
      const updatedRole = await roleRepository.save(role);
      return { success: true, role: updatedRole };
    } catch (error) {
      console.error('Error updating role:', error);
      throw error;
    }
  });

  ipcMain.handle('delete-role', async (_event: any, roleId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'USUARIOS_GESTIONAR');
      const roleRepository = dataSource.getRepository(Role);
      const currentUser = getCurrentUser();
      const role = await roleRepository.findOneBy({ id: roleId });

      if (!role) {
        return { success: false, message: 'No role found with that ID' };
      }

      role.activo = false;
      await setEntityUserTracking(dataSource, role, currentUser?.id, true);
      await roleRepository.save(role);
      return { success: true };
    } catch (error) {
      console.error('Error deleting role:', error);
      throw error;
    }
  });

  // --- UsuarioRole Handlers ---
  ipcMain.handle('get-usuario-roles', async (_event: any, usuarioId: number) => {
    try {
      const usuarioRoleRepository = dataSource.getRepository(UsuarioRole);
      return await usuarioRoleRepository.find({
        where: { usuario: { id: usuarioId } },
        relations: ['usuario', 'role', 'usuario.persona'] // Ensure role relation is loaded
      });
    } catch (error) {
      console.error('Error getting usuario roles:', error);
      throw error;
    }
  });

  ipcMain.handle('assign-role-to-usuario', async (_event: any, usuarioId: number, roleId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'USUARIOS_GESTIONAR');
      const usuarioRoleRepository = dataSource.getRepository(UsuarioRole);
      const usuarioRepository = dataSource.getRepository(Usuario);
      const roleRepository = dataSource.getRepository(Role);
      const currentUser = getCurrentUser();

      const usuario = await usuarioRepository.findOneBy({ id: usuarioId });
      if (!usuario) return { success: false, message: 'Usuario not found' };

      const role = await roleRepository.findOneBy({ id: roleId });
      if (!role) return { success: false, message: 'Role not found' };

      const existingAssignment = await usuarioRoleRepository.findOne({
        where: { usuario: { id: usuarioId }, role: { id: roleId } }
      });
      if (existingAssignment) {
        return { success: false, message: 'This role is already assigned to this user' };
      }

      const usuarioRole = usuarioRoleRepository.create({ usuario, role });
      await setEntityUserTracking(dataSource, usuarioRole, currentUser?.id, false);
      const savedUsuarioRole = await usuarioRoleRepository.save(usuarioRole);

      // Fetch the complete role with relations
       const completeUsuarioRole = await usuarioRoleRepository.findOne({
          where: { id: savedUsuarioRole.id },
          relations: ['usuario', 'role', 'usuario.persona']
       });

      return { success: true, usuarioRole: completeUsuarioRole };
    } catch (error) {
      console.error('Error assigning role to usuario:', error);
      throw error;
    }
  });

  ipcMain.handle('remove-role-from-usuario', async (_event: any, usuarioRoleId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'USUARIOS_GESTIONAR');
      const usuarioRoleRepository = dataSource.getRepository(UsuarioRole);
      const result = await usuarioRoleRepository.delete(usuarioRoleId);
      return { success: result.affected && result.affected > 0 };
    } catch (error) {
      console.error('Error removing role from usuario:', error);
      throw error;
    }
  });

  // --- TipoCliente Handlers ---
  ipcMain.handle('get-tipo-clientes', async () => {
    try {
      const tipoClienteRepository = dataSource.getRepository(TipoCliente);
      return await tipoClienteRepository.find({ order: { descripcion: 'ASC' } });
    } catch (error) {
      console.error('Error getting tipo clientes:', error);
      throw error;
    }
  });

  ipcMain.handle('get-tipo-cliente', async (_event: any, tipoClienteId: number) => {
    try {
      const tipoClienteRepository = dataSource.getRepository(TipoCliente);
      return await tipoClienteRepository.findOneBy({ id: tipoClienteId });
    } catch (error) {
      console.error('Error getting tipo cliente:', error);
      throw error;
    }
  });

  ipcMain.handle('create-tipo-cliente', async (_event: any, tipoClienteData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CLIENTES_GESTIONAR');
      const tipoClienteRepository = dataSource.getRepository(TipoCliente);
       const currentUser = getCurrentUser();
      const tipoCliente = tipoClienteRepository.create({
        descripcion: tipoClienteData.descripcion,
        activo: tipoClienteData.activo !== undefined ? tipoClienteData.activo : true,
        credito: tipoClienteData.credito !== undefined ? tipoClienteData.credito : false,
        descuento: tipoClienteData.descuento !== undefined ? tipoClienteData.descuento : false,
        porcentaje_descuento: tipoClienteData.porcentaje_descuento || 0
      });
       await setEntityUserTracking(dataSource, tipoCliente, currentUser?.id, false);
      const savedTipoCliente = await tipoClienteRepository.save(tipoCliente);
      return savedTipoCliente;
    } catch (error) {
      console.error('Error creating tipo cliente:', error);
      throw error;
    }
  });

  ipcMain.handle('update-tipo-cliente', async (_event: any, tipoClienteId: number, tipoClienteData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CLIENTES_GESTIONAR');
      const tipoClienteRepository = dataSource.getRepository(TipoCliente);
       const currentUser = getCurrentUser();
       const tipoCliente = await tipoClienteRepository.findOneBy({ id: tipoClienteId });

       if (!tipoCliente) {
           return { success: false, message: 'No tipo cliente found with that ID' };
       }

       // Merge data
       tipoClienteRepository.merge(tipoCliente, tipoClienteData);

       await setEntityUserTracking(dataSource, tipoCliente, currentUser?.id, true);
       const updatedTipoCliente = await tipoClienteRepository.save(tipoCliente);
       return { success: true, tipoCliente: updatedTipoCliente };
    } catch (error) {
      console.error('Error updating tipo cliente:', error);
      throw error;
    }
  });

  ipcMain.handle('delete-tipo-cliente', async (_event: any, tipoClienteId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CLIENTES_GESTIONAR');
      const tipoClienteRepository = dataSource.getRepository(TipoCliente);
       const currentUser = getCurrentUser();
       const tipoCliente = await tipoClienteRepository.findOneBy({ id: tipoClienteId });

       if (!tipoCliente) {
           return { success: false, message: 'No tipo cliente found with that ID' };
       }

       tipoCliente.activo = false;
       await setEntityUserTracking(dataSource, tipoCliente, currentUser?.id, true);
       await tipoClienteRepository.save(tipoCliente);
       return { success: true };
    } catch (error) {
      console.error('Error deleting tipo cliente:', error);
      throw error;
    }
  });

  // --- Cliente Handlers ---
  ipcMain.handle('get-clientes', async (_event: any, filters?: {
    nombre?: string;
    ruc?: string;
    termino?: string;
    tipoClienteId?: number;
    activo?: boolean;
    conCredito?: boolean;
  }) => {
    try {
      const clienteRepository = dataSource.getRepository(Cliente);
      const qb = clienteRepository.createQueryBuilder('cliente')
        .leftJoinAndSelect('cliente.persona', 'persona')
        .leftJoinAndSelect('cliente.tipo_cliente', 'tipo_cliente')
        .orderBy('persona.nombre', 'ASC');

      // Búsqueda unificada (un solo cuadro): nombre/apellido/razón social/ruc/documento.
      if (filters?.termino) {
        const t = `%${filters.termino.trim().toUpperCase()}%`;
        qb.andWhere(
          `(UPPER(persona.nombre) LIKE :t
            OR UPPER(COALESCE(persona.apellido, '')) LIKE :t
            OR UPPER(COALESCE(persona.documento, '')) LIKE :t
            OR UPPER(COALESCE(cliente.razon_social, '')) LIKE :t
            OR UPPER(COALESCE(cliente.ruc, '')) LIKE :t)`,
          { t },
        );
      }
      if (filters?.nombre) {
        const nombre = `%${filters.nombre.trim().toUpperCase()}%`;
        qb.andWhere(
          '(UPPER(persona.nombre) LIKE :nombre OR UPPER(COALESCE(persona.apellido, \'\')) LIKE :nombre OR UPPER(COALESCE(cliente.razon_social, \'\')) LIKE :nombre)',
          { nombre }
        );
      }
      if (filters?.ruc) {
        qb.andWhere('UPPER(COALESCE(cliente.ruc, \'\')) LIKE :ruc', {
          ruc: `%${filters.ruc.trim().toUpperCase()}%`,
        });
      }
      if (filters?.tipoClienteId !== undefined && filters.tipoClienteId !== null) {
        qb.andWhere('cliente.tipo_cliente_id = :tipoClienteId', { tipoClienteId: filters.tipoClienteId });
      }
      if (filters?.activo !== undefined) {
        qb.andWhere('cliente.activo = :activo', { activo: filters.activo });
      }
      if (filters?.conCredito !== undefined) {
        qb.andWhere('cliente.credito = :conCredito', { conCredito: filters.conCredito });
      }

      return await qb.getMany();
    } catch (error) {
      console.error('Error getting clientes:', error);
      throw error;
    }
  });

  // Buscador paginado (crear delivery, asociar cliente, cobro del PdV): búsqueda en el servidor
  // y crédito disponible por cliente, con la misma regla que el cobro a crédito.
  ipcMain.handle('get-clientes-paginated', async (_event: any, params?: {
    /** Un cliente puntual (para refrescar el crédito del ya asignado). */
    id?: number;
    termino?: string;
    page?: number;
    pageSize?: number;
    activo?: boolean;
    soloCredito?: boolean;
  }) => {
    try {
      const page = Math.max(0, Math.floor(Number(params?.page) || 0));
      const pageSize = Math.min(100, Math.max(1, Math.floor(Number(params?.pageSize) || 20)));
      const qb = dataSource.getRepository(Cliente).createQueryBuilder('cliente')
        .leftJoinAndSelect('cliente.persona', 'persona')
        .leftJoinAndSelect('cliente.tipo_cliente', 'tipo_cliente')
        .orderBy('persona.nombre', 'ASC')
        .addOrderBy('cliente.id', 'ASC')
        .skip(page * pageSize)
        .take(pageSize);

      const termino = (params?.termino || '').trim().toUpperCase();
      if (termino) {
        const t = `%${termino}%`;
        // Teléfono y documento: se comparan también sin espacios ni guiones.
        const digitos = termino.replace(/[\s-]/g, '');
        const d = `%${digitos || termino}%`;
        qb.andWhere(
          `(UPPER(persona.nombre) LIKE :t
            OR UPPER(COALESCE(persona.apellido, '')) LIKE :t
            OR UPPER(COALESCE(cliente.razon_social, '')) LIKE :t
            OR UPPER(COALESCE(cliente.ruc, '')) LIKE :t
            OR REPLACE(REPLACE(UPPER(COALESCE(persona.documento, '')), ' ', ''), '-', '') LIKE :d
            OR REPLACE(REPLACE(COALESCE(persona.telefono, ''), ' ', ''), '-', '') LIKE :d)`,
          { t, d },
        );
      }
      if (params?.activo !== undefined && params?.activo !== null) {
        qb.andWhere('cliente.activo = :activo', { activo: !!params.activo });
      }
      if (params?.id) {
        qb.andWhere('cliente.id = :id', { id: Number(params.id) });
      }
      if (params?.soloCredito) {
        qb.andWhere('cliente.credito = :cred', { cred: true });
      }

      const [clientes, total] = await qb.getManyAndCount();
      const conCredito = clientes.filter((c) => c.credito && Number(c.limite_credito) > 0).map((c) => c.id);
      const reservados = await reservadoWebPorClientes(dataSource.manager, conCredito);
      // Lo que ya descuenta una liquidación aprobada no ocupa crédito (misma regla que el cobro).
      const liberados = new Map<number, number>();
      for (const id of conCredito) liberados.set(id, await comprometidoEnLiquidacion(dataSource.manager, id));
      const items = clientes.map((c) => Object.assign(c, {
        creditoDisponible: creditoDisponibleCliente(c, (reservados.get(c.id) || 0) - (liberados.get(c.id) || 0)),
      }));
      return { items, total };
    } catch (error) {
      console.error('Error getting clientes paginated:', error);
      throw error;
    }
  });

  ipcMain.handle('get-cliente', async (_event: any, clienteId: number) => {
    try {
      const clienteRepository = dataSource.getRepository(Cliente);
      return await clienteRepository.findOne({
        where: { id: clienteId },
        relations: ['persona', 'tipo_cliente', 'convenios']
      });
    } catch (error) {
      console.error('Error getting cliente:', error);
      throw error;
    }
  });

  ipcMain.handle('create-cliente', async (_event: any, clienteData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CLIENTES_GESTIONAR');
      const clienteRepository = dataSource.getRepository(Cliente);
      const personaRepository = dataSource.getRepository(Persona);
      const tipoClienteRepository = dataSource.getRepository(TipoCliente);
      const currentUser = getCurrentUser();

      const persona = await personaRepository.findOneBy({ id: clienteData.persona?.id });
      if (!persona) throw new Error('Persona not found');

      const tipoCliente = await tipoClienteRepository.findOneBy({ id: clienteData.tipo_cliente?.id });
      if (!tipoCliente) throw new Error('Tipo Cliente not found');

      const cliente = clienteRepository.create({
        persona,
        tipo_cliente: tipoCliente,
        ruc: clienteData.ruc,
        razon_social: clienteData.razon_social,
        tributa: clienteData.tributa !== undefined ? clienteData.tributa : false,
        activo: clienteData.activo !== undefined ? clienteData.activo : true,
        credito: clienteData.credito !== undefined ? clienteData.credito : false,
        limite_credito: clienteData.limite_credito || 0
      });

      // Convenio (opcional): vincula el cliente al convenio elegido en el alta (M2M).
      if (clienteData.convenioId) {
        const convenio = await dataSource.getRepository(Convenio).findOneBy({ id: clienteData.convenioId });
        if (convenio) cliente.convenios = [convenio];
      }

      await setEntityUserTracking(dataSource, cliente, currentUser?.id, false);
      const savedCliente = await clienteRepository.save(cliente);

      // Fetch the complete cliente with relations
      const completeCliente = await clienteRepository.findOne({
          where: { id: savedCliente.id },
          relations: ['persona', 'tipo_cliente', 'convenios']
      });
      return completeCliente;
    } catch (error) {
      console.error('Error creating cliente:', error);
      throw error;
    }
  });

  ipcMain.handle('update-cliente', async (_event: any, clienteId: number, clienteData: any) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CLIENTES_GESTIONAR');
      const clienteRepository = dataSource.getRepository(Cliente);
      const personaRepository = dataSource.getRepository(Persona);
      const tipoClienteRepository = dataSource.getRepository(TipoCliente);
      const currentUser = getCurrentUser();

      const cliente = await clienteRepository.findOne({
        where: { id: clienteId },
        relations: ['persona', 'tipo_cliente', 'convenios'] // Load existing relations
      });
      if (!cliente) return { success: false, message: 'No cliente found with that ID' };

      // Update relations if provided
      if (clienteData.persona?.id) {
        const persona = await personaRepository.findOneBy({ id: clienteData.persona.id });
        if (!persona) return { success: false, message: 'Persona not found' };
        cliente.persona = persona;
      }
      if (clienteData.tipo_cliente?.id) {
        const tipoCliente = await tipoClienteRepository.findOneBy({ id: clienteData.tipo_cliente.id });
        if (!tipoCliente) return { success: false, message: 'Tipo Cliente not found' };
        cliente.tipo_cliente = tipoCliente;
      }

      // Update fields
      if (clienteData.ruc !== undefined) cliente.ruc = clienteData.ruc;
      if (clienteData.razon_social !== undefined) cliente.razon_social = clienteData.razon_social;
      if (clienteData.tributa !== undefined) cliente.tributa = clienteData.tributa;
      if (clienteData.activo !== undefined) cliente.activo = clienteData.activo;
      if (clienteData.credito !== undefined) cliente.credito = clienteData.credito;
      if (clienteData.limite_credito !== undefined) cliente.limite_credito = clienteData.limite_credito;

      // Convenio (opcional): merge aditivo — agrega el convenio elegido sin borrar
      // otras membresías del cliente. `convenioId === null` no toca nada (no destructivo).
      if (clienteData.convenioId) {
        const convenio = await dataSource.getRepository(Convenio).findOneBy({ id: clienteData.convenioId });
        if (convenio) {
          const actuales: Convenio[] = (cliente as any).convenios || [];
          if (!actuales.some((c) => c.id === convenio.id)) {
            (cliente as any).convenios = [...actuales, convenio];
          }
        }
      }

      await setEntityUserTracking(dataSource, cliente, currentUser?.id, true);
      // El saldo se mueve sólo con ajustes atómicos (#190): un `save()` con el
      // `saldoActual` leído arriba pisaría un cobro que entre en el medio
      // (#350). TypeORM no escribe las columnas en `undefined`.
      (cliente as any).saldoActual = undefined;
      const updatedCliente = await clienteRepository.save(cliente);
      const saldo = await clienteRepository.findOne({ where: { id: clienteId }, select: ['id', 'saldoActual'] });
      return { success: true, cliente: { ...updatedCliente, saldoActual: saldo?.saldoActual } };
    } catch (error) {
      console.error('Error updating cliente:', error);
      throw error;
    }
  });

  ipcMain.handle('delete-cliente', async (_event: any, clienteId: number) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, 'CLIENTES_GESTIONAR');
      const clienteRepository = dataSource.getRepository(Cliente);
      const currentUser = getCurrentUser();
      const cliente = await clienteRepository.findOneBy({ id: clienteId });

      if (!cliente) {
        return { success: false, message: 'No cliente found with that ID' };
      }

      cliente.activo = false;
      await setEntityUserTracking(dataSource, cliente, currentUser?.id, true);
      // Sin el saldo leído: no pisa un cobro concurrente (#350, ver update-cliente).
      (cliente as any).saldoActual = undefined;
      await clienteRepository.save(cliente);
      return { success: true };
    } catch (error) {
      console.error('Error deleting cliente:', error);
      throw error;
    }
  });

  // Buscar cliente por teléfono
  ipcMain.handle('buscar-cliente-por-telefono', async (_event: any, telefono: string) => {
    try {
      const personaRepo = dataSource.getRepository(Persona);
      const personas = await personaRepo.createQueryBuilder('persona')
        .where('persona.telefono LIKE :telefono', { telefono: `%${telefono}%` })
        .getMany();

      if (personas.length === 0) return null;

      // Buscar cliente vinculado a la primera persona encontrada
      const clienteRepo = dataSource.getRepository(Cliente);
      for (const persona of personas) {
        const cliente = await clienteRepo.findOne({
          where: { persona: { id: persona.id }, activo: true },
          relations: ['persona'],
        });
        if (cliente) return cliente;
      }
      return null;
    } catch (error) {
      console.error('Error buscando cliente por teléfono:', error);
      throw error;
    }
  });

  // Buscar clientes por teléfono (lista, máximo 15)
  ipcMain.handle('buscar-clientes-por-telefono', async (_event: any, telefono: string) => {
    try {
      const clienteRepo = dataSource.getRepository(Cliente);
      const clientes = await clienteRepo.createQueryBuilder('cliente')
        .innerJoinAndSelect('cliente.persona', 'persona')
        .where('persona.telefono LIKE :telefono', { telefono: `%${telefono}%` })
        .andWhere('cliente.activo = :activo', { activo: true })
        .orderBy('persona.nombre', 'ASC')
        .take(15)
        .getMany();
      return clientes;
    } catch (error) {
      console.error('Error buscando clientes por teléfono:', error);
      throw error;
    }
  });

  // Crear cliente rápido (con datos mínimos)
  // Alta rápida de cliente desde el módulo de meseros (mesa). Solo el nombre es
  // obligatorio; documento/ruc/teléfono/dirección son opcionales. No requiere
  // tipo de cliente. Crea la Persona + el Cliente en una sola llamada.
  ipcMain.handle('crear-cliente-mesa', async (_event: any, data: {
    nombre: string;
    documento?: string;
    ruc?: string;
    telefono?: string;
    direccion?: string;
  }) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, ['VENTAS_PDV', 'CLIENTES_GESTIONAR']);
      if (!data?.nombre || !data.nombre.trim()) throw new Error('El nombre es obligatorio');
      const currentUser = getCurrentUser();
      const personaRepo = dataSource.getRepository(Persona);
      const clienteRepo = dataSource.getRepository(Cliente);

      const persona = personaRepo.create({
        nombre: data.nombre.trim().toUpperCase(),
        documento: data.documento?.trim().toUpperCase() || undefined,
        telefono: data.telefono?.trim() || undefined,
        direccion: data.direccion?.trim().toUpperCase() || undefined,
      });
      await setEntityUserTracking(dataSource, persona, currentUser?.id, false);
      const savedPersona = await personaRepo.save(persona);

      const cliente = clienteRepo.create({
        persona: savedPersona,
        ruc: data.ruc?.trim().toUpperCase() || undefined,
        activo: true,
        tributa: false,
        credito: false,
        limite_credito: 0,
      });
      await setEntityUserTracking(dataSource, cliente, currentUser?.id, false);
      const savedCliente = await clienteRepo.save(cliente);

      return await clienteRepo.findOne({
        where: { id: savedCliente.id },
        relations: ['persona'],
      });
    } catch (error) {
      console.error('Error creando cliente de mesa:', error);
      throw error;
    }
  });

  ipcMain.handle('crear-cliente-rapido', async (_event: any, data: { telefono: string; nombre?: string; direccion?: string }) => {
    try {
      await ensurePermission(dataSource, getCurrentUser, ['VENTAS_PDV', 'CLIENTES_GESTIONAR']);
      const currentUser = getCurrentUser();
      const personaRepo = dataSource.getRepository(Persona);
      const clienteRepo = dataSource.getRepository(Cliente);

      // Crear persona
      const persona = personaRepo.create({
        nombre: (data.nombre || 'DELIVERY').toUpperCase(),
        telefono: data.telefono,
        direccion: data.direccion?.toUpperCase() || undefined,
      });
      await setEntityUserTracking(dataSource, persona, currentUser?.id, false);
      const savedPersona = await personaRepo.save(persona);

      // Crear cliente
      const cliente = clienteRepo.create({
        persona: savedPersona,
        activo: true,
        tributa: false,
        credito: false,
        limite_credito: 0,
      });
      await setEntityUserTracking(dataSource, cliente, currentUser?.id, false);
      const savedCliente = await clienteRepo.save(cliente);

      // Retornar con persona cargada
      return await clienteRepo.findOne({
        where: { id: savedCliente.id },
        relations: ['persona'],
      });
    } catch (error) {
      console.error('Error creando cliente rápido:', error);
      throw error;
    }
  });

} 