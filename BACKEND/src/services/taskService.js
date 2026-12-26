const mongoose = require('mongoose');
const { Task, TaskOffer, Staff, Room, Notification, AuditLog, ServiceRequest } = require('../models');
const { normalizeDepartment, getDepartmentVariants } = require('../utils/department');
const { getOfferTimeoutSeconds } = require('../config/env');
const { PUBLIC_HOTEL_FIELDS } = require('../config/hotelFields');

const PRIORITY_RANK = {
  EMERGENCY: 5,
  URGENT: 4,
  HIGH: 3,
  MEDIUM: 2,
  NORMAL: 1,
  LOW: 0
};

const getPriorityRank = (priority) => {
  const key = String(priority || '').trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(PRIORITY_RANK, key) ? PRIORITY_RANK[key] : -1;
};

const sortTasksByPriorityAndAge = (tasks) => {
  return [...tasks].sort((a, b) => {
    const rankDiff = getPriorityRank(b.priority) - getPriorityRank(a.priority);
    if (rankDiff !== 0) return rankDiff;
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return aTime - bTime; // oldest first on priority ties
  });
};

const getDuplicateOfferConflict = (err) => {
  if (!err || err.code !== 11000) return null;
  const keyPattern = err.keyPattern || {};
  if (keyPattern.taskId) return 'TASK_ALREADY_OFFERED';
  if (keyPattern.staffId) return 'STAFF_ALREADY_OFFERED';
  const msg = String(err.message || '');
  if (msg.includes('uniq_active_offer_per_task') || msg.includes('taskId')) return 'TASK_ALREADY_OFFERED';
  if (msg.includes('uniq_active_offer_per_staff') || msg.includes('staffId')) return 'STAFF_ALREADY_OFFERED';
  return 'DUPLICATE_OFFER';
};

const findTaskDoc = async (taskId) => {
  if (!taskId) return null;
  if (mongoose.Types.ObjectId.isValid(taskId)) {
    const task = await Task.findById(taskId);
    if (task) return task;
  }
  return await Task.findOne({
    $or: [{ taskCode: taskId }, { taskNumber: taskId }]
  });
};

const findStaffDoc = async (staffId) => {
  if (!staffId) return null;
  if (mongoose.Types.ObjectId.isValid(staffId)) {
    const staff = await Staff.findById(staffId);
    if (staff) return staff;
  }
  return await Staff.findOne({
    $or: [
      { staffCode: staffId },
      { staffId: staffId },
      { email: String(staffId).toLowerCase() }
    ]
  });
};

class TaskService {
  async syncServiceRequestStatus(task, newStatus, extra = {}) {
    try {
      const srId = task.serviceRequestId || task.serviceRequest;
      if (!srId) return;
      const updateData = {
        status: newStatus,
        updatedAt: new Date()
      };
      if (extra.assignedStaffId) updateData.assignedStaffId = extra.assignedStaffId;
      if (extra.assignedStaffName) updateData.assignedStaffName = extra.assignedStaffName;
      if (extra.completedAt) updateData.completedAt = extra.completedAt;
      if (extra.resolutionNotes) updateData.resolutionNotes = extra.resolutionNotes;
      await ServiceRequest.findByIdAndUpdate(srId, updateData);
    } catch (err) {
      console.warn('[TaskService] Failed to sync ServiceRequest status:', err.message);
    }
  }

  async createTask(taskData, createdByStaffId = null, requestedByGuestId = null) {
    const {
      title,
      description,
      department,
      category,
      type = 'SERVICE',
      priority = 'MEDIUM',
      hotelId,
      roomId = null,
      roomNumber = '',
      reservationId = null,
      serviceRequestId = null,
      isDemo = false
    } = taskData;

    const actualDept = department || category || 'HOUSEKEEPING';
    const actualHotelId = hotelId || taskData.hotel;

    let count = await Task.countDocuments();
    let taskCode = `TSK-${String(count + 1001).padStart(5, '0')}`;
    while (await Task.exists({ taskCode })) {
      count++;
      taskCode = `TSK-${String(count + 1001).padStart(5, '0')}`;
    }

    let rNum = roomNumber;
    if (!rNum && roomId) {
      const rm = mongoose.Types.ObjectId.isValid(roomId) ? await Room.findById(roomId) : await Room.findOne({ roomNumber: roomId });
      if (rm) rNum = rm.roomNumber;
    }

    const task = await Task.create({
      taskCode,
      taskNumber: taskCode,
      hotelId: actualHotelId,
      hotel: actualHotelId,
      department: actualDept.toUpperCase(),
      category: actualDept.toUpperCase(),
      type,
      title: title || `${actualDept.toUpperCase()} Task`,
      description: description || '',
      priority: priority.toUpperCase(),
      status: 'PENDING',
      offerStatus: 'NONE',
      roomId,
      room: roomId,
      roomNumber: rNum,
      reservationId,
      reservation: reservationId,
      serviceRequestId,
      serviceRequest: serviceRequestId,
      guestId: requestedByGuestId,
      requestedByGuest: requestedByGuestId,
      createdByStaff: createdByStaffId,
      offeredTo: [],
      offeredToStaff: [],
      declinedBy: [],
      isDemo
    });

    console.log(`[TASK CREATED]\ntaskId: ${task._id}\nhotelId: ${actualHotelId}\ndepartment: ${task.department}\nstatus: ${task.status}`);
    await this.offerTaskToNextEligibleStaff(task._id);

    return await Task.findById(task._id)
      .populate('hotelId', PUBLIC_HOTEL_FIELDS)
      .populate('roomId')
      .populate('assignedStaffId');
  }

  /**
   * Atomically creates a single active OFFERED record for (taskId, staffId).
   * Sweeps expired-but-unswept offers first, handles E11000 partial unique index conflicts,
   * and emits a notification ONLY when this call wins the atomic insert.
   */
  async _offerTaskAtomic(taskId, staffId) {
    const task = await findTaskDoc(taskId);
    if (!task) throw new Error('Task not found');
    if (task.status === 'DELETED' || task.isDeleted) {
      return { created: false, conflict: 'TASK_DELETED', offer: null };
    }
    if (['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(task.status) || task.assignedStaffId) {
      return { created: false, conflict: 'TASK_UNAVAILABLE', offer: null };
    }

    const now = new Date();
    // Sweep expired-but-unswept offers for both this task and this staff member before inserting
    await TaskOffer.updateMany(
      {
        status: 'OFFERED',
        expiresAt: { $lte: now },
        $or: [{ taskId: task._id }, { staffId }]
      },
      { $set: { status: 'TIMEOUT', respondedAt: now } }
    );

    const offerTimeoutSec = getOfferTimeoutSeconds();
    const expiresAt = new Date(now.getTime() + offerTimeoutSec * 1000);

    let offer;
    try {
      offer = await TaskOffer.create({
        taskId: task._id,
        staffId,
        hotelId: task.hotelId || task.hotel,
        status: 'OFFERED',
        offeredAt: now,
        expiresAt,
        isDemo: task.isDemo || false
      });
    } catch (err) {
      const conflict = getDuplicateOfferConflict(err);
      if (conflict) {
        return { created: false, conflict, offer: null };
      }
      throw err;
    }

    // Update task state atomically without overwriting an already-claimed task
    await Task.updateOne(
      {
        _id: task._id,
        status: { $in: ['PENDING', 'OFFERED', 'ESCALATED'] },
        assignedStaffId: null,
        isDeleted: { $ne: true }
      },
      {
        $set: { status: 'PENDING', offerStatus: 'OFFERED' },
        $addToSet: { offeredTo: staffId }
      }
    );

    console.log(`[TASK OFFER CREATED]\nofferId: ${offer._id}\ntaskId: ${offer.taskId}\nstaffId: ${offer.staffId}\nhotelId: ${offer.hotelId}\nstatus: ${offer.status}\nofferedAt: ${offer.offeredAt.toISOString()}\nexpiresAt: ${offer.expiresAt.toISOString()}`);

    // Emit exactly ONE notification strictly AFTER winning the atomic insert
    try {
      const roomTxt = task.roomNumber ? `Room ${task.roomNumber}` : 'General';
      const prioTxt = task.priority ? `${task.priority} Priority` : 'Normal Priority';
      await Notification.create({
        hotelId: task.hotelId || task.hotel,
        recipientType: 'STAFF',
        recipientId: staffId,
        type: 'TASK_OFFER',
        title: `New ${task.department} Task`,
        body: `${roomTxt} · ${task.title || task.type || 'Service Request'} (${prioTxt})`,
        read: false,
        refType: 'Task',
        refId: task._id
      });
    } catch (notifErr) {
      console.warn('[TaskDispatcher] Notification error:', notifErr.message);
    }

    return { created: true, conflict: null, offer };
  }

  async offerTask(taskId, staffId) {
    const result = await this._offerTaskAtomic(taskId, staffId);
    if (result.created) return result.offer;
    if (result.conflict === 'TASK_ALREADY_OFFERED') {
      return await TaskOffer.findOne({ taskId, status: 'OFFERED', expiresAt: { $gt: new Date() } });
    }
    return null;
  }

  async offerTaskToNextEligibleStaff(taskId) {
    const task = await findTaskDoc(taskId);
    if (!task) {
      console.log(`[TaskDispatcher] Task ${taskId} not found`);
      return null;
    }

    if (['ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'DELETED'].includes(task.status) || task.isDeleted) {
      console.log(`[TaskDispatcher] Task ${task.taskCode} status is ${task.status}. Skipping dispatch.`);
      return null;
    }

    // Idempotency: avoid creating concurrent duplicate offers for the same task
    const existingActiveOffer = await TaskOffer.findOne({
      taskId: task._id,
      status: 'OFFERED',
      expiresAt: { $gt: new Date() }
    });
    if (existingActiveOffer) {
      console.log(`[TaskDispatcher] Task ${task.taskCode} already has an active offer ${existingActiveOffer._id}. Skipping duplicate dispatch.`);
      return existingActiveOffer;
    }

    // Clean up any expired offers for this task before offering to next candidate
    await TaskOffer.updateMany(
      { taskId: task._id, status: 'OFFERED', expiresAt: { $lte: new Date() } },
      { status: 'TIMEOUT', respondedAt: new Date() }
    );

    const deptMatch = getDepartmentVariants(task.department);
    const targetHotelId = task.hotelId || task.hotel;
    console.log(`[TASK DISPATCH]\ntaskId: ${task._id}\nhotelId: ${targetHotelId}\ndepartment: ${task.department}`);

    // Find staff who currently have an active unexpired offer
    const activeOfferStaffIds = await TaskOffer.find({
      status: 'OFFERED',
      expiresAt: { $gt: new Date() }
    }).distinct('staffId');

    const excludedStaffIds = [
      ...(task.offeredTo || []),
      ...(task.declinedBy || []),
      ...activeOfferStaffIds
    ];

    // Diagnostic counts (properly combined with $and so hotel isolation is preserved)
    const onDutyCount = await Staff.countDocuments({
      $and: [
        { $or: [{ hotelId: targetHotelId }, { hotel: targetHotelId }, { hotelAccess: targetHotelId }] },
        { department: { $in: deptMatch } },
        { $or: [{ duty: { $in: ['ON', 'ON_DUTY'] } }, { dutyStatus: { $in: ['ON', 'ON_DUTY'] } }] },
        { enabled: { $ne: false } },
        { accountStatus: { $nin: ['DISABLED', 'SUSPENDED', 'DELETED'] } }
      ]
    });

    const availableCount = await Staff.countDocuments({
      $and: [
        { $or: [{ hotelId: targetHotelId }, { hotel: targetHotelId }, { hotelAccess: targetHotelId }] },
        { department: { $in: deptMatch } },
        { $or: [{ duty: { $in: ['ON', 'ON_DUTY'] } }, { dutyStatus: { $in: ['ON', 'ON_DUTY'] } }] },
        { $or: [{ availability: { $in: ['AVAILABLE', 'available'] } }, { availabilityStatus: { $in: ['AVAILABLE', 'available'] } }] },
        { $or: [{ currentTaskId: null }, { currentTaskId: { $exists: false } }] },
        { enabled: { $ne: false } },
        { accountStatus: { $nin: ['DISABLED', 'SUSPENDED', 'DELETED'] } }
      ]
    });

    const eligibleStaff = await Staff.find({
      $or: [{ hotelId: targetHotelId }, { hotel: targetHotelId }, { hotelAccess: targetHotelId }],
      department: { $in: deptMatch },
      $and: [
        {
          $or: [
            { duty: { $in: ['ON', 'ON_DUTY'] } },
            { dutyStatus: { $in: ['ON', 'ON_DUTY'] } }
          ]
        },
        {
          $or: [
            { availability: { $in: ['AVAILABLE', 'available'] } },
            { availabilityStatus: { $in: ['AVAILABLE', 'available'] } }
          ]
        },
        {
          $or: [
            { currentTaskId: null },
            { currentTaskId: { $exists: false } }
          ]
        },
        {
          $or: [
            { enabled: true },
            { enabled: { $exists: false } }
          ]
        },
        {
          accountStatus: { $nin: ['DISABLED', 'SUSPENDED', 'DELETED'] }
        }
      ],
      _id: { $nin: excludedStaffIds }
    }).sort({ lastDutyChangedAt: 1, createdAt: 1 });

    if (!eligibleStaff || eligibleStaff.length === 0) {
      console.log(`[TaskDispatcher] NO ELIGIBLE STAFF\nhotel: ${targetHotelId}\ndepartment: ${task.department}\nonDuty: ${onDutyCount}\navailable: ${availableCount}`);

      task.status = 'PENDING';
      task.offerStatus = 'NONE';
      if (task.offeredTo && task.offeredTo.length > 0) {
        task.assignmentState = 'NEEDS_MANAGER';
      }
      await task.save();
      return null;
    }

    // Iterate through eligible candidates so a concurrent STAFF_ALREADY_OFFERED conflict moves to the next candidate
    for (const selectedStaff of eligibleStaff) {
      console.log(`[ELIGIBLE STAFF]\nstaffCode: ${selectedStaff.staffCode || selectedStaff.staffId}\nhotelId: ${selectedStaff.hotelId || selectedStaff.hotel}\ndepartment: ${selectedStaff.department}\ndutyStatus: ${selectedStaff.dutyStatus || selectedStaff.duty}\navailability: ${selectedStaff.availability}\ncurrentTaskId: ${selectedStaff.currentTaskId}`);
      const attempt = await this._offerTaskAtomic(task._id, selectedStaff._id);
      if (attempt.created) {
        return attempt.offer;
      }
      if (attempt.conflict === 'TASK_ALREADY_OFFERED') {
        return await TaskOffer.findOne({
          taskId: task._id,
          status: 'OFFERED',
          expiresAt: { $gt: new Date() }
        });
      }
      if (attempt.conflict === 'TASK_DELETED' || attempt.conflict === 'TASK_UNAVAILABLE') {
        return null;
      }
    }

    // All candidates raced and received another offer concurrently
    return null;
  }

  async dispatchPendingTasksForHotelDepartment(hotelId, department) {
    if (!hotelId || !department) return [];

    const deptMatch = getDepartmentVariants(normalizeDepartment(department) || department);

    // Find active task offer task IDs to avoid duplicate dispatch
    const activeOfferTaskIds = await TaskOffer.find({
      hotelId,
      status: 'OFFERED',
      expiresAt: { $gt: new Date() }
    }).distinct('taskId');

    const rawPendingTasks = await Task.find({
      $or: [{ hotelId }, { hotel: hotelId }],
      department: { $in: deptMatch },
      status: { $in: ['PENDING', 'ESCALATED'] },
      isDeleted: { $ne: true },
      assignedStaffId: null,
      _id: { $nin: activeOfferTaskIds }
    });
    const pendingTasks = sortTasksByPriorityAndAge(rawPendingTasks);

    console.log(`[TaskDispatcher] Found ${pendingTasks.length} pending task(s) waiting in ${department} for hotel ${hotelId}`);

    const dispatched = [];
    for (const task of pendingTasks) {
      const offer = await this.offerTaskToNextEligibleStaff(task._id);
      if (offer) {
        dispatched.push(offer);
      }
    }
    return dispatched;
  }

  async acceptTaskOffer(offerId, staffId) {
    const existingOffer = mongoose.Types.ObjectId.isValid(offerId)
      ? await TaskOffer.findById(offerId)
      : await TaskOffer.findOne({ $or: [{ _id: offerId }, { taskId: offerId }] });
    if (!existingOffer) {
      throw new Error('Task offer not found');
    }

    if (existingOffer.staffId.toString() !== staffId.toString()) {
      throw new Error('You are not authorized to accept this task offer');
    }

    const staff = await findStaffDoc(staffId);
    if (!staff) {
      throw new Error('Staff member not found');
    }

    const isMgr = normalizeDepartment(staff.department) === 'manager' || (staff.role || '').toUpperCase() === 'MANAGER';
    const duty = (staff.duty || staff.dutyStatus || '').toUpperCase();
    if (!isMgr && duty !== 'ON_DUTY' && duty !== 'ON') {
      throw new Error('Cannot accept task offer while OFF_DUTY. Please start duty first.');
    }

    const now = new Date();

    // Step 1: Atomically claim the OFFER (strictly mutually exclusive with expiry/timeout/decline)
    const offer = await TaskOffer.findOneAndUpdate(
      {
        _id: existingOffer._id,
        staffId: staff._id,
        status: 'OFFERED',
        expiresAt: { $gt: now }
      },
      { $set: { status: 'ACCEPTED', respondedAt: now } },
      { new: true }
    );

    if (!offer) {
      const latest = await TaskOffer.findById(existingOffer._id);
      if (latest && latest.status === 'OFFERED' && now >= latest.expiresAt) {
        await TaskOffer.updateOne(
          { _id: latest._id, status: 'OFFERED', expiresAt: { $lte: now } },
          { $set: { status: 'TIMEOUT', respondedAt: now } }
        );
        const durationSec = Math.max(1, Math.round(((latest.expiresAt || now) - (latest.offeredAt || now)) / 1000));
        throw new Error(`Task offer expired (${durationSec} second window exceeded)`);
      }
      throw new Error(`Cannot accept offer. Current status is ${latest ? latest.status : 'UNKNOWN'}`);
    }

    // Step 2: Atomically claim the STAFF record so one employee cannot hold two tasks concurrently
    const staffClaimConditions = [
      { _id: staff._id },
      { $or: [{ currentTaskId: null }, { currentTaskId: { $exists: false } }] },
      { $or: [{ availability: { $in: ['AVAILABLE', 'available'] } }, { availabilityStatus: { $in: ['AVAILABLE', 'available'] } }] },
      { enabled: { $ne: false } },
      { accountStatus: { $nin: ['DISABLED', 'SUSPENDED', 'DELETED'] } }
    ];
    if (!isMgr) {
      staffClaimConditions.push({
        $or: [{ duty: { $in: ['ON', 'ON_DUTY'] } }, { dutyStatus: { $in: ['ON', 'ON_DUTY'] } }]
      });
    }

    const claimedStaff = await Staff.findOneAndUpdate(
      { $and: staffClaimConditions },
      { $set: { availability: 'BUSY', currentTaskId: offer.taskId } },
      { new: true }
    );

    if (!claimedStaff) {
      // Rollback Step 1
      await TaskOffer.updateOne(
        { _id: offer._id, status: 'ACCEPTED' },
        { $set: { status: 'OFFERED', respondedAt: null } }
      );
      throw new Error('You are currently BUSY with another task or no longer eligible.');
    }

    // Step 3: Atomically claim the TASK (hotel isolation + unclaimed check)
    const task = await Task.findOneAndUpdate(
      {
        _id: offer.taskId,
        $or: [{ hotelId: offer.hotelId }, { hotel: offer.hotelId }],
        status: { $in: ['PENDING', 'OFFERED', 'ESCALATED'] },
        assignedStaffId: null,
        isDeleted: { $ne: true }
      },
      {
        $set: {
          status: 'ACCEPTED',
          offerStatus: 'ACCEPTED',
          assignmentState: 'ASSIGNED',
          assignedStaffId: claimedStaff._id,
          assignedStaff: claimedStaff._id,
          assignedStaffName: claimedStaff.name || claimedStaff.fullName,
          acceptedAt: now
        }
      },
      { new: true }
    );

    if (!task) {
      // Rollback Steps 2 and 1
      await Staff.updateOne(
        { _id: claimedStaff._id, currentTaskId: offer.taskId },
        { $set: { availability: 'AVAILABLE', currentTaskId: null } }
      );
      await TaskOffer.updateOne(
        { _id: offer._id, status: 'ACCEPTED' },
        { $set: { status: 'EXPIRED', respondedAt: now } }
      );
      throw new Error('Task is no longer available or has already been assigned');
    }

    // Expire any other open offers for this task
    await TaskOffer.updateMany(
      { taskId: task._id, _id: { $ne: offer._id }, status: 'OFFERED' },
      { $set: { status: 'EXPIRED', respondedAt: now } }
    );

    await AuditLog.create({
      performedBy: claimedStaff._id,
      action: 'TASK_OFFER_ACCEPTED',
      entityType: 'Task',
      entityId: task._id.toString(),
      details: { taskCode: task.taskCode || task.taskNumber, staffCode: claimedStaff.staffCode }
    });

    await this.syncServiceRequestStatus(task, 'ACCEPTED', {
      assignedStaffId: claimedStaff._id,
      assignedStaffName: claimedStaff.name || claimedStaff.fullName
    });

    console.log(`[TaskDispatcher] Task ${task.taskCode} successfully ACCEPTED by staff ${claimedStaff.staffCode} (${claimedStaff.name})`);
    return { task, offer, staff: claimedStaff };
  }

  async acceptTask(taskIdOrOfferId, staffId) {
    const offer = await TaskOffer.findOne({
      $or: [{ _id: taskIdOrOfferId }, { taskId: taskIdOrOfferId }],
      staffId: staffId,
      status: 'OFFERED'
    });

    if (offer) {
      const res = await this.acceptTaskOffer(offer._id, staffId);
      return res.task;
    }

    const staff = await findStaffDoc(staffId);
    if (!staff) throw new Error('Staff not found');

    const isMgr = normalizeDepartment(staff.department) === 'manager' || (staff.role || '').toUpperCase() === 'MANAGER';
    const duty = (staff.duty || staff.dutyStatus || '').toUpperCase();
    if (!isMgr && duty !== 'ON_DUTY' && duty !== 'ON') {
      throw new Error('Cannot accept task while OFF_DUTY. Please start duty first.');
    }

    const targetTask = await findTaskDoc(taskIdOrOfferId);
    if (!targetTask || targetTask.isDeleted) throw new Error('Task not found');

    const staffHotel = String(staff.hotelId?._id || staff.hotelId || staff.hotel || '');
    const taskHotel = String(targetTask.hotelId?._id || targetTask.hotelId || targetTask.hotel || '');
    const staffAccess = (staff.hotelAccess || []).map(String);
    if (staffHotel && taskHotel && staffHotel !== taskHotel && !staffAccess.includes(taskHotel)) {
      throw new Error('Forbidden: Cannot accept task from another hotel property');
    }

    const now = new Date();
    const claimedStaff = await Staff.findOneAndUpdate(
      {
        $and: [
          { _id: staff._id },
          { $or: [{ currentTaskId: null }, { currentTaskId: { $exists: false } }] },
          { $or: [{ availability: { $in: ['AVAILABLE', 'available'] } }, { availabilityStatus: { $in: ['AVAILABLE', 'available'] } }] },
          { enabled: { $ne: false } },
          { accountStatus: { $nin: ['DISABLED', 'SUSPENDED', 'DELETED'] } }
        ]
      },
      { $set: { availability: 'BUSY', currentTaskId: targetTask._id } },
      { new: true }
    );

    if (!claimedStaff) {
      throw new Error('You are currently BUSY with another task');
    }

    const task = await Task.findOneAndUpdate(
      {
        _id: targetTask._id,
        status: { $in: ['PENDING', 'OFFERED', 'ESCALATED'] },
        assignedStaffId: null,
        isDeleted: { $ne: true }
      },
      {
        $set: {
          status: 'ACCEPTED',
          offerStatus: 'ACCEPTED',
          assignmentState: 'ASSIGNED',
          assignedStaffId: claimedStaff._id,
          assignedStaff: claimedStaff._id,
          assignedStaffName: claimedStaff.name || claimedStaff.fullName,
          acceptedAt: now
        }
      },
      { new: true }
    );

    if (!task) {
      await Staff.updateOne(
        { _id: claimedStaff._id, currentTaskId: targetTask._id },
        { $set: { availability: 'AVAILABLE', currentTaskId: null } }
      );
      throw new Error('Task not found or already assigned');
    }

    await TaskOffer.updateMany(
      { taskId: task._id, status: 'OFFERED' },
      { $set: { status: 'EXPIRED', respondedAt: now } }
    );

    await this.syncServiceRequestStatus(task, 'ACCEPTED', {
      assignedStaffId: claimedStaff._id,
      assignedStaffName: claimedStaff.name || claimedStaff.fullName
    });

    return task;
  }

  /**
   * Manual Manager Assignment Rules (explicit):
   * - Manager role and manager ON_DUTY are enforced by taskController.assignTask.
   * - Target staff must belong to the same hotel (or authorized hotelAccess), match the task's
   *   canonical department, have an enabled account, and be AVAILABLE with no currentTaskId.
   * - Target task must be unassigned and in an assignable state (PENDING, OFFERED, ESCALATED).
   * - Bypasses the automatic offer timer; claims Staff then Task atomically with rollback.
   */
  async assignTask(taskId, staffId, managerStaffId = null) {
    const task = await findTaskDoc(taskId);
    if (!task || task.isDeleted) throw new Error('Task not found');

    if (!['PENDING', 'OFFERED', 'ESCALATED'].includes(task.status) || task.assignedStaffId) {
      throw new Error(`Task cannot be manually assigned in status '${task.status}'`);
    }

    const staff = await findStaffDoc(staffId);
    if (!staff) throw new Error('Staff member not found');

    // Strict hotel isolation check
    const taskHotel = String(task.hotelId?._id || task.hotelId || task.hotel);
    const staffHotel = String(staff.hotelId?._id || staff.hotelId || staff.hotel);
    const staffAccess = (staff.hotelAccess || []).map(String);
    if (taskHotel !== staffHotel && !staffAccess.includes(taskHotel)) {
      throw new Error('Staff member belongs to a different hotel property');
    }

    // Canonical department match check
    const deptMatch = getDepartmentVariants(task.department);
    if (!deptMatch.includes(staff.department)) {
      throw new Error(`Staff department (${staff.department}) does not match task department (${task.department})`);
    }

    // Account status check
    if (staff.enabled === false || staff.accountStatus === 'DISABLED' || staff.accountStatus === 'DELETED' || staff.accountStatus === 'SUSPENDED') {
      throw new Error('Staff account is disabled or suspended');
    }

    const now = new Date();

    // Atomically claim staff first
    const claimedStaff = await Staff.findOneAndUpdate(
      {
        $and: [
          { _id: staff._id },
          { $or: [{ currentTaskId: null }, { currentTaskId: { $exists: false } }] },
          { $or: [{ availability: { $in: ['AVAILABLE', 'available'] } }, { availabilityStatus: { $in: ['AVAILABLE', 'available'] } }] },
          { enabled: { $ne: false } },
          { accountStatus: { $nin: ['DISABLED', 'SUSPENDED', 'DELETED'] } }
        ]
      },
      { $set: { availability: 'BUSY', currentTaskId: task._id } },
      { new: true }
    );

    if (!claimedStaff) {
      throw new Error('Staff member is currently busy with another task');
    }

    // Atomically claim task (rollback staff if task was claimed concurrently)
    const claimedTask = await Task.findOneAndUpdate(
      {
        _id: task._id,
        status: { $in: ['PENDING', 'OFFERED', 'ESCALATED'] },
        assignedStaffId: null,
        isDeleted: { $ne: true }
      },
      {
        $set: {
          status: 'ACCEPTED',
          offerStatus: 'ACCEPTED',
          assignmentState: 'ASSIGNED',
          assignedStaffId: claimedStaff._id,
          assignedStaff: claimedStaff._id,
          assignedStaffName: claimedStaff.name || claimedStaff.fullName,
          acceptedAt: now
        }
      },
      { new: true }
    );

    if (!claimedTask) {
      await Staff.updateOne(
        { _id: claimedStaff._id, currentTaskId: task._id },
        { $set: { availability: 'AVAILABLE', currentTaskId: null } }
      );
      throw new Error('Task is no longer available or has already been assigned');
    }

    // Expire any active offers for this task
    await TaskOffer.updateMany(
      { taskId: claimedTask._id, status: 'OFFERED' },
      { $set: { status: 'EXPIRED', respondedAt: now } }
    );

    await AuditLog.create({
      performedBy: managerStaffId || claimedStaff._id,
      action: 'MANAGER_ASSIGN_TASK',
      entityType: 'Task',
      entityId: claimedTask._id.toString(),
      details: { taskCode: claimedTask.taskCode, staffCode: claimedStaff.staffCode, staffName: claimedStaff.name }
    });

    await this.syncServiceRequestStatus(claimedTask, 'ACCEPTED', {
      assignedStaffId: claimedStaff._id,
      assignedStaffName: claimedStaff.name || claimedStaff.fullName
    });

    try {
      const roomTxt = claimedTask.roomNumber ? `Room ${claimedTask.roomNumber}` : 'General';
      await Notification.create({
        hotelId: claimedTask.hotelId || claimedTask.hotel,
        recipientType: 'STAFF',
        recipientId: claimedStaff._id,
        type: 'TASK_ASSIGNED',
        title: `Task Assigned by Manager`,
        body: `${roomTxt} · ${claimedTask.title || claimedTask.type} has been assigned to you.`,
        read: false,
        refType: 'Task',
        refId: claimedTask._id
      });
    } catch (notifErr) {
      console.warn('[TaskService] Notification error on manual assign:', notifErr.message);
    }

    console.log(`[TaskManager] Task ${claimedTask.taskCode} manually ASSIGNED to staff ${claimedStaff.staffCode} (${claimedStaff.name})`);
    return await Task.findById(claimedTask._id)
      .populate('hotelId', PUBLIC_HOTEL_FIELDS)
      .populate('roomId')
      .populate('assignedStaffId');
  }

  async timeoutTaskOffer(offerId) {
    const existing = mongoose.Types.ObjectId.isValid(offerId)
      ? await TaskOffer.findById(offerId)
      : await TaskOffer.findOne({ $or: [{ _id: offerId }, { taskId: offerId }] });
    if (!existing) return { success: true, message: 'Offer not found' };

    const now = new Date();
    const timedOut = await TaskOffer.findOneAndUpdate(
      { _id: existing._id, status: 'OFFERED' },
      { $set: { status: 'TIMEOUT', respondedAt: now } },
      { new: true }
    );

    if (timedOut) {
      console.log(`[TaskDispatcher] TaskOffer ${offerId} TIMED OUT. Attempting re-dispatch for Task ${timedOut.taskId}...`);
      await this.offerTaskToNextEligibleStaff(timedOut.taskId);
    }
    return { success: true, message: 'Offer timed out and passed to next eligible worker.' };
  }

  async declineTaskOffer(offerId, staffId) {
    const existing = mongoose.Types.ObjectId.isValid(offerId)
      ? await TaskOffer.findById(offerId)
      : await TaskOffer.findOne({ $or: [{ _id: offerId }, { taskId: offerId }] });
    if (!existing) throw new Error('Task offer not found');

    if (existing.staffId.toString() !== staffId.toString()) {
      throw new Error('You are not authorized to decline this task offer');
    }

    const declined = await TaskOffer.findOneAndUpdate(
      { _id: existing._id, staffId: existing.staffId, status: 'OFFERED' },
      { $set: { status: 'DECLINED', respondedAt: new Date() } },
      { new: true }
    );

    if (!declined) {
      return { success: true, message: 'Offer is no longer active.' };
    }

    await Task.updateOne(
      { _id: declined.taskId },
      { $addToSet: { declinedBy: staffId } }
    );

    console.log(`[TaskDispatcher] TaskOffer ${offerId} DECLINED by staff ${staffId}. Attempting re-dispatch for Task ${declined.taskId}...`);
    await this.offerTaskToNextEligibleStaff(declined.taskId);

    return { success: true, message: 'Offer declined. Passed to next eligible staff.' };
  }

  async declineTask(taskIdOrOfferId, staffId, reason = '') {
    const offer = await TaskOffer.findOne({
      $or: [{ _id: taskIdOrOfferId }, { taskId: taskIdOrOfferId }],
      staffId: staffId,
      status: 'OFFERED'
    });

    if (offer) {
      await this.declineTaskOffer(offer._id, staffId);
    }

    const task = await findTaskDoc(taskIdOrOfferId);
    if (task) {
      task.status = 'PENDING';
      task.offerStatus = 'NONE';
      await task.save();
      return task;
    }

    return { status: 'PENDING' };
  }

  async startTask(taskId, staffId) {
    const task = await findTaskDoc(taskId);
    if (!task) throw new Error('Task not found');

    const staff = await findStaffDoc(staffId);
    if (!staff) throw new Error('Staff member not found');

    const isMgr = staff.department === 'manager' || staff.role === 'MANAGER';
    const duty = (staff.duty || staff.dutyStatus || '').toUpperCase();
    if (!isMgr && duty !== 'ON_DUTY' && duty !== 'ON') {
      throw new Error('Cannot start task while OFF_DUTY. Please start duty first.');
    }

    const assigned = task.assignedStaffId || task.assignedStaff;
    if (assigned && assigned.toString() !== staff._id.toString()) {
      throw new Error('You are not assigned to this task');
    }

    task.status = 'IN_PROGRESS';
    task.startedAt = new Date();
    await task.save();

    await this.syncServiceRequestStatus(task, 'IN_PROGRESS');

    const targetRoomId = task.roomId || task.room;
    if (targetRoomId) {
      const room = mongoose.Types.ObjectId.isValid(targetRoomId) ? await Room.findById(targetRoomId) : await Room.findOne({ roomNumber: targetRoomId });
      if (room && (task.department === 'MAINTENANCE' || task.category === 'MAINTENANCE')) {
        room.status = 'MAINTENANCE';
        room.state = 'MAINTENANCE';
        await room.save();
      }
    }

    return task;
  }

  async completeTask(taskId, staffId, completionData = {}) {
    let notes = '';
    let proof = null;

    if (typeof completionData === 'string') {
      notes = completionData;
    } else if (typeof completionData === 'object' && completionData !== null) {
      notes = completionData.completionNotes || completionData.completionNote || '';
      proof = completionData.proofImageUrl || completionData.afterImageUrl || null;
    }

    const task = await findTaskDoc(taskId);
    if (!task) throw new Error('Task not found');

    const staff = await findStaffDoc(staffId);
    if (!staff) throw new Error('Staff member not found');

    const isMgr = staff.department === 'manager' || staff.role === 'MANAGER';
    const duty = (staff.duty || staff.dutyStatus || '').toUpperCase();
    if (!isMgr && duty !== 'ON_DUTY' && duty !== 'ON') {
      throw new Error('Cannot complete task while OFF_DUTY. Please start duty first.');
    }

    const assigned = task.assignedStaffId || task.assignedStaff;
    if (assigned && assigned.toString() !== staff._id.toString()) {
      throw new Error('You are not assigned to this task');
    }

    task.status = 'COMPLETED';
    task.completedAt = new Date();
    task.completionNotes = notes || 'Task completed';
    task.completionNote = notes || 'Task completed';
    task.proofImageUrl = proof;
    await task.save();

    await this.syncServiceRequestStatus(task, 'COMPLETED', {
      completedAt: task.completedAt,
      resolutionNotes: notes || 'Task completed'
    });

    staff.availability = 'AVAILABLE';
    staff.currentTaskId = null;
    await staff.save();

    // Trigger dispatch for waiting pending tasks
    const targetHotelId = staff.hotelId?._id || staff.hotelId || staff.hotel;
    await this.dispatchPendingTasksForHotelDepartment(targetHotelId, staff.department);

    const targetRoomId = task.roomId || task.room;
    if (targetRoomId && (task.department === 'HOUSEKEEPING' || task.type === 'CLEANING' || task.category === 'HOUSEKEEPING')) {
      const room = mongoose.Types.ObjectId.isValid(targetRoomId) ? await Room.findById(targetRoomId) : await Room.findOne({ roomNumber: targetRoomId });
      if (room && (room.status === 'CLEANING_REQUIRED' || room.state === 'CLEANING_REQUIRED')) {
        room.status = 'AVAILABLE';
        room.state = 'AVAILABLE';
        room.isClean = true;
        room.lastCleanedAt = new Date();
        await room.save();
      }
    }

    if (targetRoomId && (task.department === 'MAINTENANCE' || task.category === 'MAINTENANCE')) {
      const room = mongoose.Types.ObjectId.isValid(targetRoomId) ? await Room.findById(targetRoomId) : await Room.findOne({ roomNumber: targetRoomId });
      if (room && (room.status === 'MAINTENANCE' || room.state === 'MAINTENANCE')) {
        room.status = 'AVAILABLE';
        room.state = 'AVAILABLE';
        await room.save();
      }
    }

    return task;
  }

  async getStaffTasksAndOffers(staffId) {
    const now = new Date();

    // 1. Auto-timeout any expired offers for this staff and trigger re-dispatch (isolated)
    try {
      const expiredOffers = await TaskOffer.find({
        staffId: staffId,
        status: 'OFFERED',
        expiresAt: { $lte: now }
      });

      for (const exp of expiredOffers) {
        try {
          const timedOut = await TaskOffer.findOneAndUpdate(
            { _id: exp._id, status: 'OFFERED', expiresAt: { $lte: now } },
            { $set: { status: 'TIMEOUT', respondedAt: now } },
            { new: true }
          );
          if (!timedOut) continue;
          await this.offerTaskToNextEligibleStaff(timedOut.taskId);
        } catch (subErr) {
          console.warn('[TaskService] Sub-error timing out offer:', subErr.message);
        }
      }
    } catch (err) {
      console.warn('[TaskService] Error checking expired offers:', err.message);
    }

    // 2. Trigger dispatch for pending tasks if staff is on-duty, available, and pending tasks exist (isolated)
    let staff = null;
    try {
      staff = await findStaffDoc(staffId);
      if (
        staff &&
        (staff.duty === 'ON' || staff.duty === 'ON_DUTY' || staff.dutyStatus === 'ON_DUTY') &&
        (staff.availability === 'AVAILABLE' || staff.availability === 'available') &&
        !staff.currentTaskId &&
        (staff.enabled !== false && staff.accountStatus !== 'DISABLED')
      ) {
        const targetHotelId = staff.hotelId?._id || staff.hotelId || staff.hotel;
        const deptVariants = getDepartmentVariants(staff.department);
        const hasPendingTask = await Task.exists({
          hotelId: targetHotelId,
          department: { $in: deptVariants },
          status: 'PENDING',
          isDeleted: { $ne: true }
        });
        if (hasPendingTask) {
          await this.dispatchPendingTasksForHotelDepartment(targetHotelId, staff.department);
        }
      }
    } catch (err) {
      console.warn('[TaskService] Isolated error in staff dispatch check:', err.message);
    }

    // 3. Retrieve current pending offers, active tasks, and completed tasks
    try {
      const resolvedStaffId = staff ? staff._id : staffId;

      const rawOffers = await TaskOffer.find({
        staffId: resolvedStaffId,
        status: 'OFFERED',
        expiresAt: { $gt: now }
      })
        .populate('taskId')
        .lean();

      const pendingOffers = (rawOffers || [])
        .filter((o) => o.taskId && !o.taskId.isDeleted && o.taskId.status !== 'DELETED')
        .map((o) => ({
          ...o,
          id: o._id,
          task: o.taskId,
          taskId: o.taskId
        }));

      const rawActiveTasks = await Task.find({
        $or: [
          { assignedStaffId: resolvedStaffId },
          { assignedStaff: resolvedStaffId },
          { assignedStaffId: staffId },
          { assignedStaff: staffId }
        ],
        status: { $in: ['ACCEPTED', 'IN_PROGRESS'] },
        isDeleted: { $ne: true }
      })
        .populate('roomId', 'roomNumber room floor type')
        .populate('hotelId', 'name code hotelCode')
        .lean();

      const activeTasks = (rawActiveTasks || []).map((t) => ({
        ...t,
        id: t._id
      }));

      const rawCompletedTasks = await Task.find({
        $or: [
          { assignedStaffId: resolvedStaffId },
          { assignedStaff: resolvedStaffId },
          { assignedStaffId: staffId },
          { assignedStaff: staffId }
        ],
        status: 'COMPLETED',
        isDeleted: { $ne: true }
      })
        .populate('roomId', 'roomNumber room floor type')
        .sort({ completedAt: -1 })
        .limit(20)
        .lean();

      const completedTasks = (rawCompletedTasks || []).map((t) => ({
        ...t,
        id: t._id
      }));

      return {
        pendingOffers: pendingOffers || [],
        activeTasks: activeTasks || [],
        completedTasks: completedTasks || []
      };
    } catch (err) {
      console.error('[TaskService] Error querying tasks/offers:', err.message);
      return {
        pendingOffers: [],
        activeTasks: [],
        completedTasks: []
      };
    }
  }

  async deleteTask(taskId, managerStaff, reason = '') {
    const task = await findTaskDoc(taskId);
    if (!task) {
      throw new Error('Task not found');
    }

    // Verify hotel isolation
    const managerHotelId = String(managerStaff.hotelId?._id || managerStaff.hotelId || managerStaff.hotel || '');
    const taskHotelId = String(task.hotelId?._id || task.hotelId || task.hotel || '');
    if (managerHotelId && taskHotelId && managerHotelId !== taskHotelId) {
      throw new Error('Unauthorized: Cannot delete task from another hotel property');
    }

    // Cancel any active offers
    await TaskOffer.updateMany(
      { taskId: task._id, status: 'OFFERED' },
      { status: 'CANCELLED', respondedAt: new Date() }
    );

    // If task was in progress, release assigned staff
    const assignedStaffId = task.assignedStaffId || task.assignedStaff;
    if (assignedStaffId && ['OFFERED', 'ACCEPTED', 'IN_PROGRESS'].includes(task.status)) {
      const staffDoc = await findStaffDoc(assignedStaffId);
      if (staffDoc && String(staffDoc.currentTaskId) === String(task._id)) {
        staffDoc.currentTaskId = null;
        staffDoc.availability = 'AVAILABLE';
        await staffDoc.save();
      }
    }

    // Soft delete task - preserve original completion details if it was completed
    const previousStatus = task.status;
    task.isDeleted = true;
    task.status = 'DELETED';
    task.deletedAt = new Date();
    task.deletedBy = managerStaff._id || managerStaff.id;
    task.deleteReason = reason || 'Deleted by manager';
    await task.save();

    await this.syncServiceRequestStatus(task, 'CANCELLED');

    // Audit log
    try {
      await AuditLog.create({
        performedBy: (managerStaff._id && mongoose.Types.ObjectId.isValid(managerStaff._id)) ? managerStaff._id : null,
        action: 'TASK_DELETED',
        entityType: 'Task',
        entityId: String(task._id),
        details: {
          taskId: String(task._id),
          taskCode: task.taskCode || task.taskNumber,
          roomNumber: task.roomNumber,
          department: task.department,
          previousStatus,
          reason: task.deleteReason,
          hotelId: task.hotelId,
          completedAt: task.completedAt || null
        }
      });
    } catch (auditErr) {
      console.warn('[TaskService] Failed to create audit log for task deletion:', auditErr.message);
    }

    return task;
  }

  initOfferExpiryScheduler() {
    if (this._expiryInterval) return;
    this._expiryInterval = setInterval(async () => {
      if (mongoose.connection.readyState !== 1 || this._isCheckingExpiry) return;
      this._isCheckingExpiry = true;
      try {
        const now = new Date();
        const expiredOffers = await TaskOffer.find({
          status: 'OFFERED',
          expiresAt: { $lt: now }
        });
        for (const exp of expiredOffers) {
          try {
            const timedOut = await TaskOffer.findOneAndUpdate(
              { _id: exp._id, status: 'OFFERED', expiresAt: { $lt: now } },
              { $set: { status: 'TIMEOUT', respondedAt: now } },
              { new: true }
            );
            if (!timedOut) continue;
            console.log(`[TaskDispatcher] Background job timed out offer ${timedOut._id}. Re-dispatching task ${timedOut.taskId}...`);
            await this.offerTaskToNextEligibleStaff(timedOut.taskId);
          } catch (subErr) {
            console.warn('[TaskService] Expiry interval sub-error:', subErr.message);
          }
        }
      } catch (err) {
        console.warn('[TaskService] Expiry interval error:', err.message);
      } finally {
        this._isCheckingExpiry = false;
      }
    }, 5000);
    if (this._expiryInterval.unref) this._expiryInterval.unref();
  }

  stopOfferExpiryScheduler() {
    if (this._expiryInterval) {
      clearInterval(this._expiryInterval);
      this._expiryInterval = null;
    }
  }
}

module.exports = new TaskService();
