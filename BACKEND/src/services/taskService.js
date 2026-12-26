const mongoose = require('mongoose');
const { Task, TaskOffer, Staff, Room, Notification, AuditLog, ServiceRequest } = require('../models');
const { normalizeDepartment, getDepartmentVariants } = require('../utils/department');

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
      .populate('hotelId')
      .populate('roomId')
      .populate('assignedStaffId');
  }

  async offerTask(taskId, staffId) {
    const task = await findTaskDoc(taskId);
    if (!task) throw new Error('Task not found');
    if (task.status === 'DELETED' || task.isDeleted) {
      return null;
    }

    const offerTimeoutSec = parseInt(process.env.TASK_OFFER_TIMEOUT_SECONDS || process.env.TASK_OFFER_TIMEOUT || '60', 10);
    const offerWindowMs = (offerTimeoutSec > 0 ? offerTimeoutSec : 60) * 1000;
    const expiresAt = new Date(Date.now() + offerWindowMs);

    const offer = await TaskOffer.create({
      taskId: task._id,
      staffId: staffId,
      hotelId: task.hotelId || task.hotel,
      status: 'OFFERED',
      offeredAt: new Date(),
      expiresAt,
      isDemo: task.isDemo || false
    });

    task.status = 'PENDING';
    task.offerStatus = 'OFFERED';
    if (!task.offeredTo) task.offeredTo = [];
    task.offeredTo.push(staffId);
    await task.save();

    console.log(`[TASK OFFER CREATED]\nofferId: ${offer._id}\ntaskId: ${offer.taskId}\nstaffId: ${offer.staffId}\nhotelId: ${offer.hotelId}\nstatus: ${offer.status}\nofferedAt: ${offer.offeredAt.toISOString()}\nexpiresAt: ${offer.expiresAt.toISOString()}`);

    // Create a staff notification for this new task offer
    try {
      const roomTxt = task.roomNumber ? `Room ${task.roomNumber}` : 'General';
      const prioTxt = task.priority ? `${task.priority} Priority` : 'Normal Priority';
      await Notification.create({
        hotelId: task.hotelId || task.hotel,
        recipientType: 'STAFF',
        recipientId: staffId,
        type: 'TASK_OFFER',
        title: `🔔 New ${task.department} Task`,
        body: `${roomTxt} · ${task.title || task.type || 'Service Request'} (${prioTxt})`,
        read: false,
        refType: 'Task',
        refId: task._id
      });
    } catch (notifErr) {
      console.warn('[TaskDispatcher] Notification error:', notifErr.message);
    }

    return offer;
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

    const selectedStaff = eligibleStaff[0];
    console.log(`[ELIGIBLE STAFF]\nstaffCode: ${selectedStaff.staffCode || selectedStaff.staffId}\nhotelId: ${selectedStaff.hotelId || selectedStaff.hotel}\ndepartment: ${selectedStaff.department}\ndutyStatus: ${selectedStaff.dutyStatus || selectedStaff.duty}\navailability: ${selectedStaff.availability}\ncurrentTaskId: ${selectedStaff.currentTaskId}`);
    return await this.offerTask(task._id, selectedStaff._id);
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

    const pendingTasks = await Task.find({
      $or: [{ hotelId }, { hotel: hotelId }],
      department: { $in: deptMatch },
      status: { $in: ['PENDING', 'ESCALATED'] },
      isDeleted: { $ne: true },
      assignedStaffId: null,
      _id: { $nin: activeOfferTaskIds }
    }).sort({ priority: -1, createdAt: 1 });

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
    const offer = mongoose.Types.ObjectId.isValid(offerId) ? await TaskOffer.findById(offerId) : await TaskOffer.findOne({ $or: [{ _id: offerId }, { taskId: offerId }] });
    if (!offer) {
      throw new Error('Task offer not found');
    }

    if (offer.staffId.toString() !== staffId.toString()) {
      throw new Error('You are not authorized to accept this task offer');
    }

    if (offer.status !== 'OFFERED') {
      throw new Error(`Cannot accept offer. Current status is ${offer.status}`);
    }

    if (new Date() > offer.expiresAt) {
      offer.status = 'TIMEOUT';
      offer.respondedAt = new Date();
      await offer.save();

      const durationSec = Math.max(1, Math.round(((offer.expiresAt || new Date()) - (offer.offeredAt || new Date())) / 1000));
      throw new Error(`Task offer expired (${durationSec} second window exceeded)`);
    }

    const staff = await findStaffDoc(staffId);
    if (!staff) {
      throw new Error('Staff member not found');
    }

    const isMgr = staff.department === 'manager' || staff.role === 'MANAGER';
    const duty = (staff.duty || staff.dutyStatus || '').toUpperCase();
    if (!isMgr && duty !== 'ON_DUTY' && duty !== 'ON') {
      throw new Error('Cannot accept task offer while OFF_DUTY. Please start duty first.');
    }

    if (staff.availability === 'BUSY' || staff.currentTaskId) {
      throw new Error('You are currently BUSY with another task');
    }

    // Atomically claim the task
    const task = await Task.findOneAndUpdate(
      {
        _id: offer.taskId,
        status: { $in: ['PENDING', 'OFFERED', 'ESCALATED'] },
        assignedStaffId: null
      },
      {
        status: 'ACCEPTED',
        offerStatus: 'ACCEPTED',
        assignmentState: 'ASSIGNED',
        assignedStaffId: staff._id,
        assignedStaff: staff._id,
        assignedStaffName: staff.name || staff.fullName,
        acceptedAt: new Date()
      },
      { new: true }
    );

    if (!task) {
      throw new Error('Task is no longer available or has already been assigned');
    }

    offer.status = 'ACCEPTED';
    offer.respondedAt = new Date();
    await offer.save();

    // Expire any other open offers for this task
    await TaskOffer.updateMany(
      { taskId: task._id, _id: { $ne: offer._id }, status: 'OFFERED' },
      { status: 'EXPIRED', respondedAt: new Date() }
    );

    staff.availability = 'BUSY';
    staff.currentTaskId = task._id;
    await staff.save();

    await AuditLog.create({
      performedBy: staff._id,
      action: 'TASK_OFFER_ACCEPTED',
      entityType: 'Task',
      entityId: task._id.toString(),
      details: { taskCode: task.taskCode || task.taskNumber, staffCode: staff.staffCode }
    });

    await this.syncServiceRequestStatus(task, 'ACCEPTED', {
      assignedStaffId: staff._id,
      assignedStaffName: staff.name || staff.fullName
    });

    console.log(`[TaskDispatcher] Task ${task.taskCode} successfully ACCEPTED by staff ${staff.staffCode} (${staff.name})`);
    return { task, offer, staff };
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
    if (staff.availability === 'BUSY' || staff.currentTaskId) {
      throw new Error('You are currently BUSY with another task');
    }

    const task = await Task.findOneAndUpdate(
      {
        $or: [
          { _id: mongoose.Types.ObjectId.isValid(taskIdOrOfferId) ? taskIdOrOfferId : null },
          { taskCode: taskIdOrOfferId },
          { taskNumber: taskIdOrOfferId }
        ],
        status: { $in: ['PENDING', 'OFFERED', 'ESCALATED'] },
        assignedStaffId: null
      },
      {
        status: 'ACCEPTED',
        offerStatus: 'ACCEPTED',
        assignmentState: 'ASSIGNED',
        assignedStaffId: staff._id,
        assignedStaff: staff._id,
        assignedStaffName: staff.name || staff.fullName,
        acceptedAt: new Date()
      },
      { new: true }
    );

    if (!task) throw new Error('Task not found or already assigned');

    staff.availability = 'BUSY';
    staff.currentTaskId = task._id;
    await staff.save();

    await this.syncServiceRequestStatus(task, 'ACCEPTED', {
      assignedStaffId: staff._id,
      assignedStaffName: staff.name || staff.fullName
    });

    return task;
  }

  async assignTask(taskId, staffId, managerStaffId = null) {
    const task = await findTaskDoc(taskId);
    if (!task) throw new Error('Task not found');

    const staff = await findStaffDoc(staffId);
    if (!staff) throw new Error('Staff member not found');

    // Strict hotel isolation check
    const taskHotel = String(task.hotelId?._id || task.hotelId || task.hotel);
    const staffHotel = String(staff.hotelId?._id || staff.hotelId || staff.hotel);
    const staffAccess = (staff.hotelAccess || []).map(String);
    if (taskHotel !== staffHotel && !staffAccess.includes(taskHotel)) {
      throw new Error('Staff member belongs to a different hotel property');
    }

    // Department match check
    const deptMatch = (task.department === 'FOOD_AND_BEVERAGE' || task.department === 'FNB' || task.department === 'fnb')
      ? ['FNB', 'FOOD_AND_BEVERAGE', 'fnb', 'food_and_beverage']
      : [task.department, (task.department || '').toLowerCase(), (task.department || '').toUpperCase()];

    if (!deptMatch.includes(staff.department)) {
      throw new Error(`Staff department (${staff.department}) does not match task department (${task.department})`);
    }

    // Account status check
    if (staff.enabled === false || staff.accountStatus === 'DISABLED' || staff.accountStatus === 'DELETED') {
      throw new Error('Staff account is disabled');
    }

    // Current availability check
    if (staff.availability === 'BUSY' || staff.currentTaskId) {
      throw new Error('Staff member is currently busy with another task');
    }

    // Directly assign the task (bypassing 15s offer cycle as per requirements)
    task.status = 'ACCEPTED';
    task.offerStatus = 'ACCEPTED';
    task.assignmentState = 'ASSIGNED';
    task.assignedStaffId = staff._id;
    task.assignedStaff = staff._id;
    task.assignedStaffName = staff.name || staff.fullName;
    task.acceptedAt = new Date();
    await task.save();

    // Expire any active offers for this task
    await TaskOffer.updateMany(
      { taskId: task._id, status: 'OFFERED' },
      { status: 'EXPIRED', respondedAt: new Date() }
    );

    // Update staff status
    staff.availability = 'BUSY';
    staff.currentTaskId = task._id;
    await staff.save();

    await AuditLog.create({
      performedBy: managerStaffId || staff._id,
      action: 'MANAGER_ASSIGN_TASK',
      entityType: 'Task',
      entityId: task._id.toString(),
      details: { taskCode: task.taskCode, staffCode: staff.staffCode, staffName: staff.name }
    });

    await this.syncServiceRequestStatus(task, 'ACCEPTED', {
      assignedStaffId: staff._id,
      assignedStaffName: staff.name || staff.fullName
    });

    try {
      const roomTxt = task.roomNumber ? `Room ${task.roomNumber}` : 'General';
      await Notification.create({
        hotelId: task.hotelId || task.hotel,
        recipientType: 'STAFF',
        recipientId: staff._id,
        type: 'TASK_ASSIGNED',
        title: `📋 Task Assigned by Manager`,
        body: `${roomTxt} · ${task.title || task.type} has been assigned to you.`,
        read: false,
        refType: 'Task',
        refId: task._id
      });
    } catch (notifErr) {
      console.warn('[TaskService] Notification error on manual assign:', notifErr.message);
    }

    console.log(`[TaskManager] Task ${task.taskCode} manually ASSIGNED to staff ${staff.staffCode} (${staff.name})`);
    return await Task.findById(task._id)
      .populate('hotelId')
      .populate('roomId')
      .populate('assignedStaffId');
  }

  async timeoutTaskOffer(offerId) {
    const offer = mongoose.Types.ObjectId.isValid(offerId) ? await TaskOffer.findById(offerId) : await TaskOffer.findOne({ $or: [{ _id: offerId }, { taskId: offerId }] });
    if (!offer) return { success: true, message: 'Offer not found' };
    if (offer.status === 'OFFERED') {
      offer.status = 'TIMEOUT';
      offer.respondedAt = new Date();
      await offer.save();
      console.log(`[TaskDispatcher] TaskOffer ${offerId} TIMED OUT. Attempting re-dispatch for Task ${offer.taskId}...`);
      await this.offerTaskToNextEligibleStaff(offer.taskId);
    }
    return { success: true, message: 'Offer timed out and passed to next eligible worker.' };
  }

  async declineTaskOffer(offerId, staffId) {
    const offer = mongoose.Types.ObjectId.isValid(offerId) ? await TaskOffer.findById(offerId) : await TaskOffer.findOne({ $or: [{ _id: offerId }, { taskId: offerId }] });
    if (!offer) throw new Error('Task offer not found');

    if (offer.staffId.toString() !== staffId.toString()) {
      throw new Error('You are not authorized to decline this task offer');
    }

    offer.status = 'DECLINED';
    offer.respondedAt = new Date();
    await offer.save();

    const task = await findTaskDoc(offer.taskId);
    if (task) {
      if (!task.declinedBy) task.declinedBy = [];
      task.declinedBy.push(staffId);
      await task.save();
    }

    console.log(`[TaskDispatcher] TaskOffer ${offerId} DECLINED by staff ${staffId}. Attempting re-dispatch for Task ${offer.taskId}...`);
    await this.offerTaskToNextEligibleStaff(offer.taskId);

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
          exp.status = 'TIMEOUT';
          exp.respondedAt = now;
          await exp.save();
          await this.offerTaskToNextEligibleStaff(exp.taskId);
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
        const deptVariants = [String(staff.department).toUpperCase(), String(staff.department).toLowerCase()];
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
            exp.status = 'TIMEOUT';
            exp.respondedAt = now;
            await exp.save();
            console.log(`[TaskDispatcher] Background job timed out offer ${exp._id}. Re-dispatching task ${exp.taskId}...`);
            await this.offerTaskToNextEligibleStaff(exp.taskId);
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
