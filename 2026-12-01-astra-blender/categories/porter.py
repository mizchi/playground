"""A courier in a knit watch cap lifting a taped carton."""
import bpy
from math import cos, sin, tau
from mathutils import Vector
from cellist import aim, box, key, loft, oval, paint, portrait, rod


def build():
    skin=paint("Ochre porcelain",(.51,.274,.157))
    dark=paint("Espresso",(.035,.023,.018))
    lip=paint("Umber lips",(.30,.106,.075))
    cap=paint("Persimmon wool",(.78,.147,.047))
    thread=paint("Amber knit",(.91,.253,.074))
    olive=paint("Spruce twill",(.052,.169,.139))
    trim=paint("Pale sage",(.32,.46,.32))
    pants=paint("Indigo canvas",(.042,.080,.119))
    leather=paint("Brown leather",(.15,.068,.032))
    sole=paint("Vulcanized sole",(.034,.039,.034))
    board=paint("Corrugated kraft",(.57,.32,.137))
    tape=paint("Gummed tape",(.75,.49,.236))
    paper=paint("Shipping label",(.89,.83,.68))
    for s in (-1,1):
        hip=(s*.092,.06,.775)
        knee=(s*.15,-.132,.433)
        ankle=(s*.16,.012,.125)
        rod("Canvas thigh",hip,knee,.092,.073,pants)
        oval("Knee panel",knee,(.073,.073,.073),pants)
        rod("Tapered trouser",knee,ankle,.070,.048,pants)
        rod("Rolled hem",(s*.159,-.003,.153),ankle,.053,.053,trim)
        box("Boot sole",(s*.16,-.044,.019),(.12,.224,.038),sole,.016)
        oval("Leather toe",(s*.16,-.05,.063),(.059,.110,.052),leather)
        oval("Boot shaft",(s*.16,.01,.104),(.051,.060,.070),leather)
        for j in range(3):
            box("Boot lace",(s*.16,-.083+j*.014,.110+j*.006),(.056,.006,.005),tape,.002)
    loft("Trouser seat",[(0,.064,.701,.141,.084),(0,.063,.747,.161,.115),
                         (0,.06,.832,.145,.104)],pants)
    loft("Work jacket",[(0,y,z,rx,ry) for z,y,rx,ry in [
        (.773,.049,.165,.117),(.806,.049,.175,.124),(.88,.032,.161,.113),
        (.971,-.004,.159,.11),(1.07,-.047,.186,.120),
        (1.151,-.071,.201,.106),(1.182,-.078,.187,.095),
        (1.210,-.083,.075,.070)]],olive)
    for s in (-1,1):
        collar=box("Folded jacket collar",(s*.054,-.151,1.183),(.085,.022,.047),trim,.008)
        collar.rotation_euler.y=s*.49
        pocket=box("Flapped breast pocket",(s*.102,-.147,1.069),(.073,.022,.069),olive)
        pocket.rotation_euler.x=-.30
        flap=box("Pocket flap",(s*.102,-.154,1.096),(.08,.024,.018),trim,.005)
        flap.rotation_euler.x=-.30
    rod("Jacket placket",(0,-.079,.814),(0,-.175,1.169),.006,.007,trim)
    for j in range(5):
        oval("Brass snap",(0,-.085-j*.019,.841+j*.068),(.007,.005,.007),tape)
    box("Dispatch patch",(.102,-.160,1.111),(.051,.005,.017),paper,.002)
    rod("Neck",(0,-.085,1.185),(0,-.100,1.257),.060,.052,skin)
    portrait(-.105,1.236,skin,dark,lip)
    oval("Hair at nape",(0,-.054,1.355),(.082,.057,.079),dark)
    for s in (-1,1):
        oval("Sideburn",(s*.084,-.10,1.343),(.010,.021,.030),dark)
    loft("Watch cap",[(0,y,z,rx,ry) for z,y,rx,ry in [
        (1.362,-.098,.093,.092),(1.389,-.096,.101,.10),
        (1.427,-.090,.098,.097),(1.461,-.080,.085,.084),
        (1.484,-.069,.056,.060),(1.492,-.067,.025,.029)]],cap)
    for i in range(46):
        a=tau*i/46
        rod("Ribbed cap brim",(.093*cos(a),-.098+.092*sin(a),1.365),
            (.100*cos(a),-.096+.098*sin(a),1.397),.0023,.0023,thread)
    center=Vector((0,-.318,.647))
    parcel=box("Parcel",center,(.366,.257,.258),board,.009)
    def attach(obj):
        obj.parent=parcel
        obj.location-=center
        return obj
    for p,d in [((0,-.318,.777),(.046,.250,.003)),
                ((0,-.448,.647),(.046,.003,.251)),
                ((0,-.188,.647),(.046,.003,.251))]:
        attach(box("Tape",p,d,tape,.001))
    attach(box("Address label",(.092,-.449,.665),(.116,.003,.074),paper,.001))
    for j,width in enumerate((.074,.053,.065)):
        attach(box("Address line",(.082,-.452,.684-.007*j),(width,.002,.0025),dark,.0005))
    for j,w in enumerate((2,1,3,1,1,2,1,3,2,1,3,1)):
        attach(box("Routing barcode",(.049+j*.0062,-.452,.644),(.0014*w,.002,.012),dark,.0005))
    arms=[]
    for s in (-1,1):
        shoulder=(s*.181,-.077,1.142)
        elbow=(s*.239,-.106,.872)
        wrist=(s*.192,-.319,.617)
        oval("Shoulder seam",shoulder,(.069,.068,.067),olive)
        upper=rod("Work sleeve",shoulder,elbow,.069,.054,olive)
        lower=rod("Rolled sleeve",elbow,wrist,.053,.036,olive)
        joint=oval("Sleeve elbow",elbow,(.054,.054,.054),olive)
        cuff=rod("Cuff",elbow,wrist,.041,.040,trim)
        attach(oval("Supporting palm",wrist,(.025,.048,.043),skin))
        for j in range(4):
            attach(oval("Gripping finger",(s*.186,-.350+j*.018,.594),
                        (.014,.008,.027),skin))
        attach(oval("Thumb",(s*.182,-.359,.638),(.014,.020,.018),skin))
        arms.append((s,Vector(shoulder),Vector(wrist),upper,lower,joint,cuff))
    for frame in range(1,34):
        lift=.076*(1-cos(tau*(frame-1)/32))
        delta=Vector((0,.024*lift/.152,lift))
        parcel.location=center+delta
        key(parcel,frame)
        for s,shoulder,wrist,upper,lower,joint,cuff in arms:
            hand=wrist+delta
            # Intersect two spheres so elbow flexion preserves both sleeve lengths.
            axis=hand-shoulder
            distance=axis.length
            axis.normalize()
            pole=Vector((s*.52,.90,-.38))
            pole=(pole-axis*pole.dot(axis)).normalized()
            along=(.307**2-.294**2+distance**2)/(2*distance)
            elbow=shoulder+axis*along+pole*max(0,.307**2-along**2)**.5
            aim(upper,shoulder,elbow)
            aim(lower,elbow,hand)
            aim(cuff,elbow.lerp(hand,.86),hand)
            joint.location=elbow
            key(joint,frame)
            for obj in (upper,lower,cuff):
                key(obj,frame,("location","rotation_euler","scale"))
